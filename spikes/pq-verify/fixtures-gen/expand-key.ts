// Raw FIPS 204 ML-DSA public key -> the "expanded key" bytes that the ZKNOX
// ETHDILITHIUM verifiers (branch mldsa87 @ d46aa70) take as `pk` in calldata.
//
// Layout (read from lib/ETHDILITHIUM/src/ZKNOX_dilithium*.sol and
// lib/ETHDILITHIUM/js/mldsa65.js):
//   K*L polys of A_hat (row-major, A_hat[i][j] at index i*L + j), then K polys of
//   t1_hat = NTT(t1_i * 2^13), each poly = 32-byte length word (=32) followed by
//   32 big-endian words; word m holds coefficients 8m..8m+7, coefficient 8m+f
//   in bits [32f, 32f+32). Then a length word (=64) and tr = SHAKE256(pk, 64).
// A_hat = ExpandA(rho) is already in the NTT domain (RejNTTPoly), FIPS 204 Alg. 32/30.
import { shake128, shake256 } from '@noble/hashes/sha3.js';

export const Q = 8380417;
const N = 256;
const D = 13;

export type Params = { name: string; K: number; L: number; pkBytes: number; sigBytes: number };
export const ML_DSA_44: Params = { name: 'ML-DSA-44', K: 4, L: 4, pkBytes: 1312, sigBytes: 2420 };
export const ML_DSA_65: Params = { name: 'ML-DSA-65', K: 6, L: 5, pkBytes: 1952, sigBytes: 3309 };

const mulmod = (a: number, b: number): number => Number((BigInt(a) * BigInt(b)) % BigInt(Q));

function powmod(b: number, e: number): number {
  let r = 1;
  let x = b % Q;
  while (e > 0) {
    if (e & 1) r = mulmod(r, x);
    x = mulmod(x, x);
    e >>= 1;
  }
  return r;
}

const brv8 = (k: number): number => {
  let r = 0;
  for (let i = 0; i < 8; i++) r |= ((k >> i) & 1) << (7 - i);
  return r;
};

// zetas[k] = 1753^brv8(k) mod q (FIPS 204 §7.5)
const ZETAS = Array.from({ length: N }, (_, k) => powmod(1753, brv8(k)));

/** FIPS 204 Algorithm 41 (NTT). Input coefficients in [0, q). */
function ntt(w: number[]): number[] {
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

/** FIPS 204 Algorithm 30 (RejNTTPoly) on seed rho || s || r. */
function rejNttPoly(rho: Uint8Array, s: number, r: number): number[] {
  const seed = new Uint8Array(34);
  seed.set(rho, 0);
  seed[32] = s;
  seed[33] = r;
  const xof = shake128.create({});
  xof.update(seed);
  const out: number[] = [];
  while (out.length < N) {
    const buf = new Uint8Array(168);
    xof.xofInto(buf);
    for (let k = 0; k + 3 <= buf.length && out.length < N; k += 3) {
      const t = (buf[k] | (buf[k + 1] << 8) | (buf[k + 2] << 16)) & 0x7fffff;
      if (t < Q) out.push(t);
    }
  }
  return out;
}

/** SimpleBitUnpack with 10-bit coefficients (t1). */
function unpackT1(bytes: Uint8Array): number[] {
  const out: number[] = [];
  for (let i = 0; i < N; i++) {
    const bit = i * 10;
    const byte = bit >> 3;
    const v = (bytes[byte] | (bytes[byte + 1] << 8)) >> (bit & 7);
    out.push(v & 0x3ff);
  }
  return out;
}

const hexWord = (v: bigint): string => v.toString(16).padStart(64, '0');

function encodePoly(coeffs: number[]): string {
  let s = hexWord(32n);
  for (let m = 0; m < 32; m++) {
    let w = 0n;
    for (let f = 0; f < 8; f++) w |= BigInt(coeffs[8 * m + f]) << BigInt(32 * f);
    s += hexWord(w);
  }
  return s;
}

/** Returns the expanded key as a 0x-prefixed hex string. */
export function expandPublicKey(p: Params, pk: Uint8Array): string {
  if (pk.length !== p.pkBytes) throw new Error(`${p.name}: pk is ${pk.length} bytes, expected ${p.pkBytes}`);
  const rho = pk.slice(0, 32);
  let hex = '';
  for (let i = 0; i < p.K; i++) for (let j = 0; j < p.L; j++) hex += encodePoly(rejNttPoly(rho, j, i));
  for (let i = 0; i < p.K; i++) {
    const t1 = unpackT1(pk.slice(32 + 320 * i, 32 + 320 * (i + 1)));
    hex += encodePoly(ntt(t1.map((c) => mulmod(c, 1 << D))));
  }
  const tr = shake256(pk, { dkLen: 64 });
  hex += hexWord(64n) + Buffer.from(tr).toString('hex');
  const expectedBytes = (p.K * p.L + p.K) * 1056 + 96;
  if (hex.length !== 2 * expectedBytes) throw new Error('bad expanded length');
  return '0x' + hex;
}
