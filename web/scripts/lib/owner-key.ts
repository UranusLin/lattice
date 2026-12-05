/** Owner ML-DSA key file (web/.secrets/owner-mldsa.json) and the PQ level selection. Never prints secrets. */
import { existsSync, readFileSync } from "node:fs";
import type { Hex } from "viem";
import { bytesToHex } from "viem";
import { fromBase64, isPqAlg, sign, verify, type PqAlg } from "../../src/lib/pq";
import { OWNER_KEY_FILE } from "./hedera";

export type OwnerKey = { alg: PqAlg; publicKey: Uint8Array; secretKey: Uint8Array };

/** PQ_LEVEL env: "ML-DSA-65" (default), "ML-DSA-44", or just 65 / 44. */
export function pqLevel(): PqAlg {
  const raw = (process.env.PQ_LEVEL ?? "ML-DSA-65").trim().toUpperCase();
  const alg = raw === "65" ? "ML-DSA-65" : raw === "44" ? "ML-DSA-44" : raw;
  if (!isPqAlg(alg)) throw new Error(`PQ_LEVEL must be ML-DSA-65 or ML-DSA-44`);
  return alg;
}

export function loadOwnerKey(): OwnerKey {
  if (!existsSync(OWNER_KEY_FILE))
    throw new Error(`no owner key at ${OWNER_KEY_FILE}: run owner-keygen first`);
  const j = JSON.parse(readFileSync(OWNER_KEY_FILE, "utf8")) as {
    alg: unknown;
    publicKey: string;
    secretKey: string;
  };
  if (!isPqAlg(j.alg)) throw new Error(`owner key file has unsupported alg`);
  return { alg: j.alg, publicKey: fromBase64(j.publicKey), secretKey: fromBase64(j.secretKey) };
}

/** Signs a 32-byte digest (pure ML-DSA, empty context) and self-verifies before returning the hex signature. */
export function ownerSign(key: OwnerKey, digest: Hex): Hex {
  const msg = Uint8Array.from(Buffer.from(digest.slice(2), "hex"));
  if (msg.length !== 32) throw new Error("digest must be 32 bytes");
  const sig = sign(key.alg, key.secretKey, msg);
  if (!verify(key.alg, key.publicKey, msg, sig)) throw new Error("ML-DSA self-verification failed");
  return bytesToHex(sig);
}
