/**
 * Owner ML-DSA key at rest: PBKDF2-SHA-256 -> AES-256-GCM (WebCrypto). Pure functions, no storage.
 *
 * - A fresh 16-byte salt and 12-byte IV per encryption.
 * - The algorithm and public key are kept in clear (so the UI can compare the key with the vault
 *   while locked) and bound to the ciphertext as AES-GCM additional data, so they cannot be swapped.
 * - Demo-grade custody: the passphrase is the only protection, and the decrypted key lives in page memory.
 */
import {
  fromBase64,
  generateKey,
  isPqAlg,
  PQ_SIZES,
  sign,
  toBase64,
  verify,
  type PqAlg,
} from "../pq";

export const PBKDF2_ITERATIONS = 600_000;
export const MIN_PBKDF2_ITERATIONS = 310_000;

export type OwnerKey = { alg: PqAlg; publicKey: Uint8Array; secretKey: Uint8Array };

export type StoredKey = {
  v: 1;
  alg: PqAlg;
  /** base64, in clear */
  publicKey: string;
  kdf: { name: "PBKDF2"; hash: "SHA-256"; iterations: number; salt: string };
  cipher: { name: "AES-GCM"; iv: string; data: string };
  createdAt: number;
};

export class KeyFileError extends Error {
  override name = "KeyFileError";
}

export class WrongPassphraseError extends Error {
  override name = "WrongPassphraseError";
  constructor() {
    super("Wrong passphrase, or the stored key is damaged.");
  }
}

const enc = new TextEncoder();

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle;
  if (!s)
    throw new Error(
      "WebCrypto is not available (the page must be served over HTTPS or localhost).",
    );
  return s;
}

function buf(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

function aad(alg: PqAlg, publicKey: Uint8Array): ArrayBuffer {
  const head = enc.encode(`lattice-owner-key/v1/${alg}/`);
  const out = new Uint8Array(head.length + publicKey.length);
  out.set(head);
  out.set(publicKey, head.length);
  return out.buffer;
}

async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
): Promise<CryptoKey> {
  const base = await subtle().importKey("raw", enc.encode(passphrase), "PBKDF2", false, [
    "deriveKey",
  ]);
  return subtle().deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Checks sizes and that the secret key signs something the public key verifies. */
export function assertKeyPair(k: OwnerKey): void {
  if (!isPqAlg(k.alg))
    throw new KeyFileError(`Unsupported algorithm: ${String(k.alg)}. Use ML-DSA-44 or ML-DSA-65.`);
  const s = PQ_SIZES[k.alg];
  if (k.publicKey.length !== s.publicKey)
    throw new KeyFileError(
      `${k.alg} public key must be ${s.publicKey} bytes, got ${k.publicKey.length}.`,
    );
  if (k.secretKey.length !== s.secretKey)
    throw new KeyFileError(
      `${k.alg} secret key must be ${s.secretKey} bytes, got ${k.secretKey.length}.`,
    );
  const probe = enc.encode("lattice key check");
  let ok = false;
  try {
    ok = verify(k.alg, k.publicKey, probe, sign(k.alg, k.secretKey, probe));
  } catch {
    ok = false;
  }
  if (!ok) throw new KeyFileError("The secret key does not match the public key.");
}

export async function encryptKey(
  key: OwnerKey,
  passphrase: string,
  opts: { iterations?: number; now?: number } = {},
): Promise<StoredKey> {
  if (passphrase.length < 8) throw new Error("Use a passphrase of at least 8 characters.");
  const iterations = opts.iterations ?? PBKDF2_ITERATIONS;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await deriveKey(passphrase, salt, iterations);
  const data = new Uint8Array(
    await subtle().encrypt(
      { name: "AES-GCM", iv: buf(iv), additionalData: aad(key.alg, key.publicKey) },
      k,
      buf(key.secretKey),
    ),
  );
  return {
    v: 1,
    alg: key.alg,
    publicKey: toBase64(key.publicKey),
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: toBase64(salt) },
    cipher: { name: "AES-GCM", iv: toBase64(iv), data: toBase64(data) },
    createdAt: opts.now ?? Math.floor(Date.now() / 1000),
  };
}

export async function decryptKey(stored: StoredKey, passphrase: string): Promise<OwnerKey> {
  if (stored.v !== 1 || !isPqAlg(stored.alg)) throw new Error("Unknown stored key format.");
  const publicKey = fromBase64(stored.publicKey);
  const k = await deriveKey(passphrase, fromBase64(stored.kdf.salt), stored.kdf.iterations);
  let secretKey: Uint8Array;
  try {
    secretKey = new Uint8Array(
      await subtle().decrypt(
        {
          name: "AES-GCM",
          iv: buf(fromBase64(stored.cipher.iv)),
          additionalData: aad(stored.alg, publicKey),
        },
        k,
        buf(fromBase64(stored.cipher.data)),
      ),
    );
  } catch {
    throw new WrongPassphraseError();
  }
  const key = { alg: stored.alg, publicKey, secretKey };
  assertKeyPair(key);
  return key;
}

/** Parses an owner key file `{ alg, publicKey, secretKey }` (base64) and checks the pair. */
export function parseKeyFile(text: string): OwnerKey {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new KeyFileError("The file is not JSON.");
  }
  if (!v || typeof v !== "object") throw new KeyFileError("The file must hold a JSON object.");
  const o = v as Record<string, unknown>;
  if (!isPqAlg(o.alg)) throw new KeyFileError(`"alg" must be "ML-DSA-44" or "ML-DSA-65".`);
  if (typeof o.publicKey !== "string" || typeof o.secretKey !== "string") {
    throw new KeyFileError(`"publicKey" and "secretKey" must be base64 strings.`);
  }
  let publicKey: Uint8Array, secretKey: Uint8Array;
  try {
    publicKey = fromBase64(o.publicKey);
    secretKey = fromBase64(o.secretKey);
  } catch {
    throw new KeyFileError("publicKey or secretKey is not valid base64.");
  }
  const key = { alg: o.alg, publicKey, secretKey };
  assertKeyPair(key);
  return key;
}

/** The export format is the import format. */
export function keyFileJson(key: OwnerKey): string {
  return `${JSON.stringify({ alg: key.alg, publicKey: toBase64(key.publicKey), secretKey: toBase64(key.secretKey) }, null, 2)}\n`;
}

export function newOwnerKey(alg: PqAlg = "ML-DSA-65"): OwnerKey {
  const { publicKey, secretKey } = generateKey(alg);
  return { alg, publicKey, secretKey };
}
