/**
 * Thin wrapper over @noble/post-quantum ML-DSA (FIPS 204).
 *
 * noble 0.7 argument order:
 *   sign(message, secretKey, opts?)            -> signature
 *   verify(signature, message, publicKey, opts?) -> boolean
 *
 * We always use pure ML-DSA with an empty context and the library's default
 * hedged signing (32 fresh random bytes per signature).
 */
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";

export type PqAlg = "ML-DSA-44" | "ML-DSA-65";

export const PQ_ALGS: readonly PqAlg[] = ["ML-DSA-44", "ML-DSA-65"] as const;

const IMPL = {
  "ML-DSA-44": ml_dsa44,
  "ML-DSA-65": ml_dsa65,
} as const;

export type PqSizes = { publicKey: number; secretKey: number; signature: number; seed: number };

function sizesOf(alg: PqAlg): PqSizes {
  const l = IMPL[alg].lengths;
  const { publicKey, secretKey, signature, seed } = l;
  if (
    publicKey === undefined ||
    secretKey === undefined ||
    signature === undefined ||
    seed === undefined
  ) {
    throw new Error(`@noble/post-quantum did not report lengths for ${alg}`);
  }
  return { publicKey, secretKey, signature, seed };
}

/** Byte sizes per algorithm, read from the library. */
export const PQ_SIZES: Readonly<Record<PqAlg, Readonly<PqSizes>>> = Object.freeze({
  "ML-DSA-44": Object.freeze(sizesOf("ML-DSA-44")),
  "ML-DSA-65": Object.freeze(sizesOf("ML-DSA-65")),
});

export function isPqAlg(value: unknown): value is PqAlg {
  return value === "ML-DSA-44" || value === "ML-DSA-65";
}

function impl(alg: PqAlg) {
  if (!isPqAlg(alg)) throw new Error(`unsupported PQ algorithm: ${String(alg)}`);
  return IMPL[alg];
}

/** Generate a key pair. A 32-byte seed makes it deterministic. */
export function generateKey(
  alg: PqAlg,
  seed?: Uint8Array,
): { publicKey: Uint8Array; secretKey: Uint8Array } {
  const d = impl(alg);
  if (seed !== undefined && seed.length !== PQ_SIZES[alg].seed) {
    throw new Error(`${alg} seed must be ${PQ_SIZES[alg].seed} bytes`);
  }
  const { publicKey, secretKey } = d.keygen(seed);
  return { publicKey, secretKey };
}

/** Pure ML-DSA, empty context, hedged signing. */
export function sign(alg: PqAlg, secretKey: Uint8Array, message: Uint8Array): Uint8Array {
  const d = impl(alg);
  if (!(secretKey instanceof Uint8Array) || secretKey.length !== PQ_SIZES[alg].secretKey) {
    throw new Error(`${alg} secret key must be ${PQ_SIZES[alg].secretKey} bytes`);
  }
  return d.sign(message, secretKey);
}

/** Never throws: any malformed input returns false. */
export function verify(
  alg: PqAlg,
  publicKey: Uint8Array,
  message: Uint8Array,
  signature: Uint8Array,
): boolean {
  try {
    if (!isPqAlg(alg)) return false;
    const s = PQ_SIZES[alg];
    if (!(publicKey instanceof Uint8Array) || publicKey.length !== s.publicKey) return false;
    if (!(signature instanceof Uint8Array) || signature.length !== s.signature) return false;
    if (!(message instanceof Uint8Array)) return false;
    return IMPL[alg].verify(signature, message, publicKey) === true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- base64
// Standard alphabet with padding. No Buffer: works in browsers, Node 16+, edge runtimes.

const CHUNK = 0x8000;

export function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

const B64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** Strict decode: rejects whitespace, URL-safe alphabet, missing padding and non-canonical trailing bits. */
export function fromBase64(str: string): Uint8Array {
  if (typeof str !== "string" || !B64_RE.test(str)) throw new Error("invalid base64");
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (toBase64(out) !== str) throw new Error("non-canonical base64");
  return out;
}
