import { describe, expect, it } from "vitest";
import { toBase64 } from "../pq";
import {
  decryptKey,
  encryptKey,
  KeyFileError,
  keyFileJson,
  MIN_PBKDF2_ITERATIONS,
  newOwnerKey,
  parseKeyFile,
  PBKDF2_ITERATIONS,
  WrongPassphraseError,
} from "./key-crypto";

const FAST = { iterations: 1000, now: 1 };

describe("owner key vault crypto", () => {
  const key = newOwnerKey("ML-DSA-65");

  it("uses at least the required PBKDF2 work factor by default", () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(MIN_PBKDF2_ITERATIONS);
  });

  it("round-trips and never stores the secret key in clear", async () => {
    const stored = await encryptKey(key, "correct horse battery", FAST);
    expect(stored.kdf).toMatchObject({ name: "PBKDF2", hash: "SHA-256", iterations: 1000 });
    // Bytes 0..31 of an ML-DSA secret key are rho, shared with the public key; probe past them.
    expect(JSON.stringify(stored)).not.toContain(toBase64(key.secretKey.subarray(300, 360)));
    const back = await decryptKey(stored, "correct horse battery");
    expect(back.secretKey).toEqual(key.secretKey);
    expect(back.publicKey).toEqual(key.publicKey);
  });

  it("uses a fresh salt and IV each time", async () => {
    const a = await encryptKey(key, "correct horse battery", FAST);
    const b = await encryptKey(key, "correct horse battery", FAST);
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.cipher.iv).not.toBe(b.cipher.iv);
  });

  it("rejects a wrong passphrase", async () => {
    const stored = await encryptKey(key, "correct horse battery", FAST);
    await expect(decryptKey(stored, "wrong passphrase!")).rejects.toBeInstanceOf(
      WrongPassphraseError,
    );
  });

  it("binds the public key: swapping it breaks decryption", async () => {
    const stored = await encryptKey(key, "correct horse battery", FAST);
    const other = newOwnerKey("ML-DSA-65");
    await expect(
      decryptKey({ ...stored, publicKey: toBase64(other.publicKey) }, "correct horse battery"),
    ).rejects.toBeInstanceOf(WrongPassphraseError);
  });

  it("refuses short passphrases", async () => {
    await expect(encryptKey(key, "short", FAST)).rejects.toThrow(/at least 8/);
  });
});

describe("key files", () => {
  const key = newOwnerKey("ML-DSA-44");

  it("export then import gives the same key", () => {
    const back = parseKeyFile(keyFileJson(key));
    expect(back.alg).toBe("ML-DSA-44");
    expect(back.secretKey).toEqual(key.secretKey);
  });

  it("rejects malformed files with a reason", () => {
    expect(() => parseKeyFile("nope")).toThrow(KeyFileError);
    expect(() =>
      parseKeyFile(JSON.stringify({ alg: "RSA", publicKey: "", secretKey: "" })),
    ).toThrow(/alg/);
    expect(() =>
      parseKeyFile(JSON.stringify({ alg: "ML-DSA-44", publicKey: "AAAA", secretKey: "AAAA" })),
    ).toThrow(/bytes/);
  });

  it("rejects a mismatched pair", () => {
    const other = newOwnerKey("ML-DSA-44");
    const mixed = JSON.stringify({
      alg: "ML-DSA-44",
      publicKey: toBase64(other.publicKey),
      secretKey: toBase64(key.secretKey),
    });
    expect(() => parseKeyFile(mixed)).toThrow(/does not match/);
  });
});
