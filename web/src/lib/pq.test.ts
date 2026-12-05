import { describe, expect, it } from "vitest";
import { ml_dsa44, ml_dsa65 } from "@noble/post-quantum/ml-dsa.js";
import { fromBase64, generateKey, PQ_ALGS, PQ_SIZES, sign, toBase64, verify } from "./pq";

const enc = (s: string) => new TextEncoder().encode(s);
const RAW = { "ML-DSA-44": ml_dsa44, "ML-DSA-65": ml_dsa65 } as const;

describe("PQ_SIZES", () => {
  it("matches FIPS 204 sizes reported by the library", () => {
    expect(PQ_SIZES["ML-DSA-44"]).toMatchObject({
      publicKey: 1312,
      secretKey: 2560,
      signature: 2420,
    });
    expect(PQ_SIZES["ML-DSA-65"]).toMatchObject({
      publicKey: 1952,
      secretKey: 4032,
      signature: 3309,
    });
  });
});

describe.each(PQ_ALGS)("%s", (alg) => {
  const keys = generateKey(alg);
  const msg = enc("rebalance HBAR->USDC 12.5");

  it("generates keys of the declared sizes", () => {
    expect(keys.publicKey.length).toBe(PQ_SIZES[alg].publicKey);
    expect(keys.secretKey.length).toBe(PQ_SIZES[alg].secretKey);
  });

  it("is deterministic with a seed", () => {
    const seed = new Uint8Array(32).fill(7);
    const a = generateKey(alg, seed);
    const b = generateKey(alg, seed);
    expect(a.publicKey).toEqual(b.publicKey);
    expect(() => generateKey(alg, new Uint8Array(31))).toThrow();
  });

  it("signs and verifies; hedged signatures differ", () => {
    const s1 = sign(alg, keys.secretKey, msg);
    const s2 = sign(alg, keys.secretKey, msg);
    expect(s1.length).toBe(PQ_SIZES[alg].signature);
    expect(s1).not.toEqual(s2);
    expect(verify(alg, keys.publicKey, msg, s1)).toBe(true);
    expect(verify(alg, keys.publicKey, msg, s2)).toBe(true);
  });

  it("detects tampering", () => {
    const sig = sign(alg, keys.secretKey, msg);
    const badSig = sig.slice();
    badSig[100] ^= 1;
    expect(verify(alg, keys.publicKey, msg, badSig)).toBe(false);
    const badMsg = msg.slice();
    badMsg[0] ^= 1;
    expect(verify(alg, keys.publicKey, badMsg, sig)).toBe(false);
    const other = generateKey(alg);
    expect(verify(alg, other.publicKey, msg, sig)).toBe(false);
  });

  it("never throws on malformed input", () => {
    const sig = sign(alg, keys.secretKey, msg);
    expect(verify(alg, keys.publicKey, msg, sig.subarray(1))).toBe(false);
    expect(verify(alg, keys.publicKey.subarray(1), msg, sig)).toBe(false);
    expect(verify(alg, new Uint8Array(0), msg, new Uint8Array(0))).toBe(false);
    // @ts-expect-error runtime garbage
    expect(verify(alg, "x", msg, sig)).toBe(false);
    // @ts-expect-error runtime garbage
    expect(verify("ML-DSA-87", keys.publicKey, msg, sig)).toBe(false);
    expect(
      verify(alg, keys.publicKey, msg, new Uint8Array(PQ_SIZES[alg].signature).fill(0xff)),
    ).toBe(false);
  });

  it("cross-checks with the raw noble API (empty context, pure ML-DSA)", () => {
    const raw = RAW[alg];
    const ours = sign(alg, keys.secretKey, msg);
    expect(raw.verify(ours, msg, keys.publicKey)).toBe(true);
    const theirs = raw.sign(msg, keys.secretKey);
    expect(verify(alg, keys.publicKey, msg, theirs)).toBe(true);
    // a signature with a non-empty context must not verify under ours
    const ctxSig = raw.sign(msg, keys.secretKey, { context: new Uint8Array([1]) });
    expect(verify(alg, keys.publicKey, msg, ctxSig)).toBe(false);
  });
});

describe("base64", () => {
  it("round-trips all lengths and byte values", () => {
    for (let n = 0; n < 70; n++) {
      const b = new Uint8Array(n).map((_, i) => (i * 37 + n) & 0xff);
      expect(fromBase64(toBase64(b))).toEqual(b);
    }
    const big = new Uint8Array(100_000).map((_, i) => i & 0xff);
    expect(fromBase64(toBase64(big))).toEqual(big);
  });

  it("matches known vectors", () => {
    expect(toBase64(new Uint8Array([]))).toBe("");
    expect(toBase64(enc("f"))).toBe("Zg==");
    expect(toBase64(enc("foob"))).toBe("Zm9vYg==");
    expect(toBase64(new Uint8Array([0xfb, 0xff]))).toBe("+/8=");
  });

  it("rejects non-canonical input", () => {
    for (const bad of ["Zg", "Zg=", "Zh==", "Z g==", "-_8=", "Zm9v\n", "====", "Zm9vYg==="]) {
      expect(() => fromBase64(bad), bad).toThrow();
    }
  });
});
