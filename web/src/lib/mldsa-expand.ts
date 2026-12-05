/**
 * Turns a raw FIPS 204 ML-DSA public key into the "expanded key" the on-chain
 * ZKNOX verifiers take (contracts/lib/ETHDILITHIUM @ d46aa70, ZKNOX_dilithium
 * for ML-DSA-44, ZKNOX_dilithium65 for ML-DSA-65). The vault never sees the raw
 * key: the expanded key is written in chunks to an MlDsaKeyStore and sealed
 * against `expandedKeyHash`.
 *
 * Layout (K x L = 4x4 for ML-DSA-44, 6x5 for ML-DSA-65):
 *   K*L polynomials of A_hat = ExpandA(rho), row-major (A_hat[i][j] at i*L + j),
 *       already in the NTT domain (FIPS 204 Alg. 32 / RejNTTPoly);
 *   K polynomials t1_hat[i] = NTT(t1[i] * 2^13) (FIPS 204 Alg. 41);
 *   each polynomial = a 32-byte word holding 32, then 32 big-endian words, word
 *       m holding coefficient 8m+f in bits [32f, 32f+32);
 *   then a word holding 64 and tr = SHAKE256(publicKey, 64).
 * Total: 21,216 bytes (ML-DSA-44), 38,112 bytes (ML-DSA-65).
 *
 * Signatures need no conversion: the verifier takes the raw FIPS 204 signature
 * (pure ML-DSA, empty context) exactly as noble returns it.
 */
import { shake128, shake256 } from "@noble/hashes/sha3.js";
import { keccak256, type Hex } from "viem";

type Level = { k: number; l: number; publicKey: number };

const LEVELS: Record<"ML-DSA-44" | "ML-DSA-65", Level> = {
  "ML-DSA-44": { k: 4, l: 4, publicKey: 1312 },
  "ML-DSA-65": { k: 6, l: 5, publicKey: 1952 },
};

const Q = 8380417;
const N = 256;
const POLY_BYTES = 32 + 32 * 32;
const QB = BigInt(Q);

const mulmod = (a: number, b: number): number => Number((BigInt(a) * BigInt(b)) % QB);

function powmod(base: number, exp: number): number {
  let r = 1;
  let x = base % Q;
  for (let e = exp; e > 0; e >>= 1) {
    if (e & 1) r = mulmod(r, x);
    x = mulmod(x, x);
  }
  return r;
}

function brv8(k: number): number {
  let r = 0;
  for (let i = 0; i < 8; i++) r |= ((k >> i) & 1) << (7 - i);
  return r;
}

/** zetas[k] = 1753^brv8(k) mod q (FIPS 204 section 7.5). */
const ZETAS: readonly number[] = Array.from({ length: N }, (_, k) => powmod(1753, brv8(k)));

/** FIPS 204 Algorithm 41. Coefficients in [0, q). */
function ntt(w: readonly number[]): number[] {
  const a = w.slice();
  let m = 0;
  for (let len = 128; len >= 1; len >>= 1) {
    for (let start = 0; start < N; start += 2 * len) {
      const z = ZETAS[++m];
      for (let j = start; j < start + len; j++) {
        const t = mulmod(z, a[j + len]);
        a[j + len] = (a[j] - t + Q) % Q;
        a[j] = (a[j] + t) % Q;
      }
    }
  }
  return a;
}

/** FIPS 204 Algorithm 30 on seed rho || s || r. */
function rejNttPoly(rho: Uint8Array, s: number, r: number): number[] {
  const seed = new Uint8Array(34);
  seed.set(rho, 0);
  seed[32] = s;
  seed[33] = r;
  const xof = shake128.create({});
  xof.update(seed);
  const out: number[] = [];
  const buf = new Uint8Array(168);
  while (out.length < N) {
    xof.xofInto(buf);
    for (let k = 0; k + 3 <= buf.length && out.length < N; k += 3) {
      const t = (buf[k] | (buf[k + 1] << 8) | (buf[k + 2] << 16)) & 0x7fffff;
      if (t < Q) out.push(t);
    }
  }
  return out;
}

/** SimpleBitUnpack of one t1 polynomial (10-bit coefficients, 320 bytes). */
function unpackT1(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < N; i++) {
    const bit = i * 10;
    const byte = bit >> 3;
    out.push(((bytes[byte] | (bytes[byte + 1] << 8)) >> (bit & 7)) & 0x3ff);
  }
  return out;
}

/**
 * Writes one polynomial at `off`: the length word, then 32 big-endian words;
 * coefficient 8m+f is field f (bits 32f..32f+31) of word m.
 */
function writePoly(out: Uint8Array, off: number, coeffs: readonly number[]): void {
  out[off + 31] = 32; // length word
  for (let m = 0; m < 32; m++) {
    const wordEnd = off + 32 + 32 * m + 32; // exclusive end of word m
    for (let f = 0; f < 8; f++) {
      const v = coeffs[8 * m + f];
      const p = wordEnd - 4 * (f + 1); // field f occupies bytes [p, p+4) counted from the low end
      out[p] = (v >>> 24) & 0xff;
      out[p + 1] = (v >>> 16) & 0xff;
      out[p + 2] = (v >>> 8) & 0xff;
      out[p + 3] = v & 0xff;
    }
  }
}

/** Raw FIPS 204 public key -> expanded key for the on-chain verifier of the same level. */
export function expandPublicKey(alg: "ML-DSA-44" | "ML-DSA-65", publicKey: Uint8Array): Uint8Array {
  const p = LEVELS[alg];
  if (!p) throw new Error(`unsupported algorithm ${String(alg)}`);
  if (publicKey.length !== p.publicKey) {
    throw new Error(`${alg}: public key is ${publicKey.length} bytes, expected ${p.publicKey}`);
  }
  const polys = p.k * p.l + p.k;
  const out = new Uint8Array(polys * POLY_BYTES + 32 + 64);
  const rho = publicKey.subarray(0, 32);
  let idx = 0;
  for (let i = 0; i < p.k; i++) {
    for (let j = 0; j < p.l; j++) writePoly(out, POLY_BYTES * idx++, rejNttPoly(rho, j, i));
  }
  for (let i = 0; i < p.k; i++) {
    const t1 = unpackT1(publicKey.subarray(32 + 320 * i, 32 + 320 * (i + 1)));
    writePoly(out, POLY_BYTES * idx++, ntt(t1.map((c) => mulmod(c, 1 << 13))));
  }
  const trOff = polys * POLY_BYTES;
  out[trOff + 31] = 64;
  out.set(shake256(publicKey, { dkLen: 64 }), trOff + 32);
  return out;
}

/** keccak256 of the expanded key: the `expectedHash` an MlDsaKeyStore is constructed with. */
export function expandedKeyHash(expanded: Uint8Array): Hex {
  return keccak256(expanded);
}

/** Splits the expanded key into chunks of at most `size` bytes for MlDsaKeyStore.append (12,000 recommended). */
export function chunk(expanded: Uint8Array, size: number): Uint8Array[] {
  if (!Number.isInteger(size) || size <= 0)
    throw new Error("chunk size must be a positive integer");
  const out: Uint8Array[] = [];
  for (let off = 0; off < expanded.length; off += size) out.push(expanded.slice(off, off + size));
  return out;
}
