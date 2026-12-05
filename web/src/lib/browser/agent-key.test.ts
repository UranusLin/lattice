import { describe, expect, it } from "vitest";
import { keccak256 } from "viem";
import { generateKey, toBase64 } from "../pq";
import { parseSiteKey } from "./agent-key";

describe("parseSiteKey", () => {
  const { publicKey } = generateKey("ML-DSA-65", new Uint8Array(32).fill(1));
  const good = {
    alg: "ML-DSA-65",
    publicKey: toBase64(publicKey),
    agentAddress: "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac",
    publicKeyKeccak256: keccak256(publicKey),
  };

  it("accepts the file the key script writes", () => {
    const k = parseSiteKey(good);
    expect(k.publicKey).toEqual(publicKey);
    expect(k.address).toBe(good.agentAddress);
  });
  it("rejects a hash that does not match", () => {
    expect(() => parseSiteKey({ ...good, publicKeyKeccak256: `0x${"00".repeat(32)}` })).toThrow(
      /does not match/,
    );
  });
  it("rejects wrong sizes and algs", () => {
    expect(() => parseSiteKey({ ...good, alg: "ML-DSA-44" })).toThrow(/1312 bytes/);
    expect(() => parseSiteKey({ ...good, alg: "Ed25519" })).toThrow(/alg/);
  });
});
