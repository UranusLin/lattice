import { describe, expect, it } from "vitest";
import { hexToBytes, keccak256, stringToBytes } from "viem";
import { verify } from "../pq";
import { newOwnerKey } from "./key-crypto";
import { signDigest } from "./pq-action";

describe("signDigest", () => {
  const key = newOwnerKey("ML-DSA-65");
  const digest = keccak256(stringToBytes("LATTICE_APPROVE test"));

  it("signs the 32 raw bytes, not the hex text", () => {
    const sig = hexToBytes(signDigest(key, digest));
    expect(sig.length).toBe(3309);
    expect(verify("ML-DSA-65", key.publicKey, hexToBytes(digest), sig)).toBe(true);
    expect(verify("ML-DSA-65", key.publicKey, stringToBytes(digest), sig)).toBe(false);
  });

  it("refuses a digest that is not 32 bytes", () => {
    expect(() => signDigest(key, "0x1234")).toThrow(/32 bytes/);
  });

  it("refuses a key whose halves do not match", () => {
    const other = newOwnerKey("ML-DSA-65");
    expect(() => signDigest({ ...key, publicKey: other.publicKey }, digest)).toThrow(
      /did not verify/,
    );
  });
});
