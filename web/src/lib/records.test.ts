import { describe, expect, it } from "vitest";
import { keccak256, stringToBytes } from "viem";
import { generateKey, PQ_SIZES, toBase64, fromBase64, verify as pqVerify } from "./pq";
import {
  canonicalize,
  decodeEnvelope,
  encodeEnvelope,
  EnvelopeDecodeError,
  recordHash,
  signRecord,
  verifyChain,
  verifyEnvelope,
  ZERO_HASH,
  type AgentRecord,
  type Envelope,
  type Json,
} from "./records";

const keys = generateKey("ML-DSA-65", new Uint8Array(32).fill(1));
const AGENT = "alpha.lattice.eth";

function decision(seq: number, prev: `0x${string}`): AgentRecord {
  return {
    v: 1,
    kind: "decision",
    agent: AGENT,
    seq,
    ts: 1_764_900_000 + seq,
    prev,
    inputs: { price: "0.1732", vol: "0.04", window: 24 },
    decision: {
      action: "rebalance",
      sell: "HBAR",
      buy: "USDC",
      amountIn: "1250000000",
      confidence: "0.71",
    },
  };
}

function buildChain(n: number): Envelope[] {
  const out: Envelope[] = [];
  let prev = ZERO_HASH;
  for (let i = 0; i < n; i++) {
    const r = decision(i, prev);
    out.push(signRecord(r, "ML-DSA-65", keys.secretKey));
    prev = recordHash(r);
  }
  return out;
}

describe("canonicalize", () => {
  it("sorts keys recursively and strips whitespace", () => {
    expect(canonicalize({ b: 1, a: [3, { d: true, c: null }], "": "x" })).toBe(
      '{"":"x","a":[3,{"c":null,"d":true}],"b":1}',
    );
  });

  it("is stable across insertion order (same string and hash)", () => {
    const a: AgentRecord = {
      v: 1,
      kind: "outcome",
      agent: AGENT,
      seq: 3,
      ts: 10,
      prev: ZERO_HASH.replace(/0$/, "1") as `0x${string}`,
      status: "ok",
      tx: `0x${"ab".repeat(32)}`,
    };
    const b = {
      tx: a.tx,
      status: "ok",
      prev: a.prev,
      ts: 10,
      seq: 3,
      agent: AGENT,
      kind: "outcome",
      v: 1,
    } as AgentRecord;
    expect(canonicalize(a as unknown as Json)).toBe(canonicalize(b as unknown as Json));
    expect(recordHash(a)).toBe(recordHash(b));
  });

  it("sorts by UTF-16 code units, not locale", () => {
    expect(canonicalize({ b: 1, B: 2, a: 3, é: 4, "\u{1F600}": 5, "￿": 6 })).toBe(
      '{"B":2,"a":3,"b":1,"é":4,"\u{1F600}":5,"￿":6}',
    );
    // integer-like keys are not moved first (unlike JS property order)
    expect(canonicalize({ b: 1, "10": 2, "2": 3 })).toBe('{"10":2,"2":3,"b":1}');
  });

  it("escapes strings like JSON.stringify", () => {
    expect(canonicalize({ s: 'a"b\\c\n\u0001' })).toBe('{"s":"a\\"b\\\\c\\n\\u0001"}');
  });

  it("rejects values that have no single canonical form", () => {
    const bad: unknown[] = [
      undefined,
      { a: undefined },
      [1, undefined],
      () => 1,
      1.5,
      NaN,
      Infinity,
      2 ** 53,
      BigInt(1),
      Symbol("x"),
      new Date(0),
      new Uint8Array(1),
      new Map(),
      [1, , 2],
    ];
    for (const v of bad) expect(() => canonicalize(v as Json)).toThrow();
    const cyc: Record<string, unknown> = {};
    cyc.self = cyc;
    expect(() => canonicalize(cyc as Json)).toThrow();
  });

  it("allows shared (non-cyclic) references and -0", () => {
    const shared = { x: 1 };
    expect(canonicalize({ a: shared, b: shared })).toBe('{"a":{"x":1},"b":{"x":1}}');
    expect(canonicalize({ z: -0 })).toBe('{"z":0}');
  });
});

describe("recordHash", () => {
  it("is keccak256 of the canonical UTF-8 bytes", () => {
    const r = decision(0, ZERO_HASH);
    expect(recordHash(r)).toBe(keccak256(stringToBytes(canonicalize(r as unknown as Json))));
    expect(recordHash(r)).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("changes when any field changes", () => {
    const r = decision(0, ZERO_HASH);
    expect(recordHash({ ...r, ts: r.ts + 1 })).not.toBe(recordHash(r));
  });

  it("rejects malformed records", () => {
    const r = decision(0, ZERO_HASH);
    expect(() => recordHash({ ...r, prev: `0x${"11".repeat(32)}` })).toThrow(); // seq 0 must have zero prev
    expect(() => recordHash({ ...r, extra: 1 } as AgentRecord)).toThrow();
    expect(() => recordHash({ ...r, tx: undefined })).toThrow();
    expect(() => recordHash({ ...r, inputs: null })).toThrow(); // absent optional keys are omitted, never null
    expect(() => recordHash({ ...r, decision: null })).toThrow();
    expect(() => recordHash({ ...r, inputs: { amount: 1.5 } })).toThrow();
  });
});

describe("envelopes", () => {
  const r = decision(0, ZERO_HASH);
  const env = signRecord(r, "ML-DSA-65", keys.secretKey);

  it("signs the canonical record bytes", () => {
    expect(verifyEnvelope(env, keys.publicKey)).toBe(true);
    const sig = fromBase64(env.sig);
    expect(sig.length).toBe(PQ_SIZES["ML-DSA-65"].signature);
    expect(
      pqVerify("ML-DSA-65", keys.publicKey, stringToBytes(canonicalize(r as unknown as Json)), sig),
    ).toBe(true);
  });

  it("detects a flipped signature byte", () => {
    const sig = fromBase64(env.sig);
    sig[0] ^= 1;
    expect(verifyEnvelope({ ...env, sig: toBase64(sig) }, keys.publicKey)).toBe(false);
  });

  it("detects a changed field", () => {
    expect(verifyEnvelope({ ...env, r: { ...r, ts: r.ts + 1 } }, keys.publicKey)).toBe(false);
    expect(
      verifyEnvelope({ ...env, r: { ...r, decision: { action: "hold" } } }, keys.publicKey),
    ).toBe(false);
    expect(verifyEnvelope({ ...env, r: { ...r, status: "ok" } }, keys.publicKey)).toBe(false);
  });

  it("rejects the wrong key, wrong alg, garbage", () => {
    expect(verifyEnvelope(env, generateKey("ML-DSA-65").publicKey)).toBe(false);
    expect(verifyEnvelope({ ...env, alg: "ML-DSA-44" }, keys.publicKey)).toBe(false);
    expect(verifyEnvelope({ ...env, sig: "!!" }, keys.publicKey)).toBe(false);
    expect(verifyEnvelope(null as unknown as Envelope, keys.publicKey)).toBe(false);
  });

  it("verifies regardless of key order in the received record", () => {
    const reordered = JSON.parse(
      JSON.stringify({
        sig: env.sig,
        alg: env.alg,
        r: Object.fromEntries(Object.entries(r).reverse()),
      }),
    );
    expect(verifyEnvelope(reordered, keys.publicKey)).toBe(true);
  });

  it("encode/decode round trip, encoding is canonical", () => {
    const s = encodeEnvelope(env);
    expect(s).toBe(canonicalize(env as unknown as Json));
    const back = decodeEnvelope(s);
    expect(back).toEqual(env);
    expect(verifyEnvelope(back, keys.publicKey)).toBe(true);
  });

  it("decode rejects malformed envelopes with a typed error", () => {
    const good = JSON.parse(encodeEnvelope(env));
    const cases: [string, string][] = [
      ["not json", "json"],
      ["[]", "shape"],
      ["null", "shape"],
      [JSON.stringify({ ...good, extra: 1 }), "shape"],
      [JSON.stringify({ r: good.r, alg: good.alg }), "shape"],
      [JSON.stringify({ ...good, alg: "ML-DSA-87" }), "alg"],
      [JSON.stringify({ ...good, sig: 5 }), "sig"],
      [JSON.stringify({ ...good, sig: "abc" }), "sig"],
      [JSON.stringify({ ...good, sig: toBase64(new Uint8Array(10)) }), "sig"],
      [JSON.stringify({ ...good, alg: "ML-DSA-44" }), "sig"], // 65-size sig under 44
      [JSON.stringify({ ...good, r: { ...good.r, extra: true } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, v: 2 } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, kind: "other" } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, seq: -1 } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, seq: "0" } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, ts: 1.5 } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, prev: "0x00" } }), "record"],
      [
        JSON.stringify({
          ...good,
          r: { ...good.r, prev: ZERO_HASH.toUpperCase().replace("0X", "0x") + "" },
        }).replace(/0x0{64}/, `0x${"A".repeat(64)}`),
        "record",
      ],
      [JSON.stringify({ ...good, r: { ...good.r, tx: "0x1234" } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, status: null } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, inputs: { amount: 1.25 } } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, agent: "" } }), "record"],
      [JSON.stringify({ ...good, r: { ...good.r, inputs: null } }), "record"],
    ];
    for (const [s, code] of cases) {
      let err: unknown;
      try {
        decodeEnvelope(s);
      } catch (e) {
        err = e;
      }
      expect(err, s.slice(0, 80)).toBeInstanceOf(EnvelopeDecodeError);
      expect((err as EnvelopeDecodeError).code, s.slice(0, 80)).toBe(code);
    }
  });
});

describe("verifyChain", () => {
  const allOk = (c: { sigOk: boolean; prevOk: boolean; seqOk: boolean }) =>
    c.sigOk && c.prevOk && c.seqOk;

  it("accepts a valid chain", () => {
    const chain = buildChain(5);
    const res = verifyChain(chain, keys.publicKey);
    expect(res).toHaveLength(5);
    expect(res.every(allOk)).toBe(true);
    expect(res.map((c) => c.seq)).toEqual([0, 1, 2, 3, 4]);
    expect(res[2].hash).toBe(recordHash(chain[2].r));
    expect(res.map((c) => c.index)).toEqual([0, 1, 2, 3, 4]);
  });

  it("flags a missing record", () => {
    const chain = buildChain(5);
    const res = verifyChain([chain[0], chain[1], chain[3], chain[4]], keys.publicKey);
    expect(res.map(allOk)).toEqual([true, true, false, true]);
    expect(res[2]).toMatchObject({ sigOk: true, seqOk: false, prevOk: false });
  });

  it("flags a wrong prev (signed by the agent, so sig is fine)", () => {
    const chain = buildChain(3);
    const forged = signRecord(
      { ...chain[2].r, prev: `0x${"22".repeat(32)}` },
      "ML-DSA-65",
      keys.secretKey,
    );
    const res = verifyChain([chain[0], chain[1], forged], keys.publicKey);
    expect(res[2]).toMatchObject({ sigOk: true, seqOk: true, prevOk: false });
  });

  it("flags a repeated seq", () => {
    const chain = buildChain(3);
    const dup = signRecord({ ...chain[1].r, ts: 999 }, "ML-DSA-65", keys.secretKey);
    const res = verifyChain([chain[0], chain[1], dup, chain[2]], keys.publicKey);
    expect(res[2]).toMatchObject({ sigOk: true, seqOk: false, prevOk: false });
    // seq 2 follows the duplicate's seq 1, but its prev is the original record's hash
    expect(res[3]).toMatchObject({ sigOk: true, seqOk: true, prevOk: false });
  });

  it("flags a tampered record", () => {
    const chain = buildChain(3);
    const tampered = { ...chain[1], r: { ...chain[1].r, decision: { action: "hold" } } };
    const res = verifyChain([chain[0], tampered, chain[2]], keys.publicKey);
    expect(res[1].sigOk).toBe(false);
    expect(res[2].prevOk).toBe(false); // hash of the tampered record no longer matches
  });

  it("requires genesis unless anchored", () => {
    const chain = buildChain(4);
    const tail = chain.slice(2);
    expect(verifyChain(tail, keys.publicKey)[0]).toMatchObject({ seqOk: false, prevOk: false });
    const anchored = verifyChain(tail, keys.publicKey, { seq: 1, hash: recordHash(chain[1].r) });
    expect(anchored.every(allOk)).toBe(true);
  });

  it("never throws on garbage", () => {
    const chain = buildChain(2);
    const junk = [null, 5, {}, { r: null }, { r: { v: 1 } }, chain[1]] as unknown as Envelope[];
    const res = verifyChain([chain[0], ...junk], keys.publicKey);
    expect(res).toHaveLength(7);
    for (const c of res.slice(1, 6))
      expect(c).toMatchObject({
        seq: -1,
        hash: ZERO_HASH,
        sigOk: false,
        seqOk: false,
        prevOk: false,
      });
    expect(res[6]).toMatchObject({ sigOk: true, seqOk: false, prevOk: false }); // predecessor unknown
    expect(verifyChain(null as unknown as Envelope[], keys.publicKey)).toEqual([]);
    expect(verifyChain(chain, new Uint8Array(3)).every((c) => !c.sigOk)).toBe(true);
  });
});
