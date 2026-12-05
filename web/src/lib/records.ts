/**
 * Agent decision log: canonical JSON, record hash, ML-DSA envelopes, chain check.
 *
 * Canonical JSON rules (the bytes that are hashed and signed):
 * - object keys sorted by UTF-16 code unit order (plain Array#sort), recursively;
 * - no whitespace; arrays keep their order; strings and keys escaped by JSON.stringify;
 * - numbers must be safe integers. Amounts, prices and anything fractional MUST be
 *   strings (e.g. "12.5", or base units "1250000000"), so every encoder in every
 *   language produces the same bytes;
 * - undefined, functions, symbols, bigint, NaN/Infinity, non-integers, non-plain
 *   objects (Date, Map, Uint8Array, class instances) and cycles throw;
 * - optional record fields are omitted when absent, never written as null and never
 *   present as undefined (an explicit undefined throws).
 */
import { keccak256, stringToBytes } from "viem";
import {
  fromBase64,
  isPqAlg,
  PQ_SIZES,
  sign as pqSign,
  toBase64,
  verify as pqVerify,
  type PqAlg,
} from "./pq";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Hex32 = `0x${string}`;

export type AgentRecord = {
  v: 1;
  kind: "decision" | "outcome";
  /** ENS name of the agent. */
  agent: string;
  seq: number;
  /** Unix seconds. */
  ts: number;
  /** recordHash of the previous record; 32 zero bytes for seq 0. */
  prev: `0x${string}`;
  inputs?: Json;
  decision?: Json;
  tx?: `0x${string}`;
  status?: string;
  reason?: string;
  /** recordHash of the decision record an outcome refers to. */
  ref?: `0x${string}`;
};

export type Envelope = { r: AgentRecord; alg: PqAlg; sig: string /* base64 */ };

export const ZERO_HASH: `0x${string}` = `0x${"00".repeat(32)}`;

// ---------------------------------------------------------------- canonical JSON

function isPlainObject(v: object): boolean {
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function canon(value: unknown, path: string, stack: Set<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      if (!Number.isSafeInteger(value)) {
        throw new CanonicalizeError(
          `${path}: numbers must be safe integers (use strings for amounts), got ${value}`,
        );
      }
      return Object.is(value, -0) ? "0" : String(value);
    case "object": {
      if (stack.has(value)) throw new CanonicalizeError(`${path}: cycle`);
      stack.add(value);
      let out: string;
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (let i = 0; i < value.length; i++) {
          if (!(i in value)) throw new CanonicalizeError(`${path}[${i}]: sparse array`);
          parts.push(canon(value[i], `${path}[${i}]`, stack));
        }
        out = `[${parts.join(",")}]`;
      } else {
        if (!isPlainObject(value)) throw new CanonicalizeError(`${path}: not a plain object`);
        if (Object.getOwnPropertySymbols(value).length > 0)
          throw new CanonicalizeError(`${path}: symbol keys`);
        const obj = value as Record<string, unknown>;
        const keys = Object.keys(obj).sort();
        out = `{${keys.map((k) => `${JSON.stringify(k)}:${canon(obj[k], `${path}.${k}`, stack)}`).join(",")}}`;
      }
      stack.delete(value);
      return out;
    }
    default:
      // undefined, bigint, function, symbol
      throw new CanonicalizeError(`${path}: unsupported ${typeof value}`);
  }
}

export class CanonicalizeError extends Error {
  override name = "CanonicalizeError";
}

/** Deterministic JSON. Throws CanonicalizeError on anything that is not strict Json. */
export function canonicalize(value: Json): string {
  return canon(value, "$", new Set());
}

const utf8 = (s: string) => stringToBytes(s);

// ---------------------------------------------------------------- record validation

const RECORD_KEYS = new Set([
  "v",
  "kind",
  "agent",
  "seq",
  "ts",
  "prev",
  "inputs",
  "decision",
  "tx",
  "status",
  "reason",
  "ref",
]);
const HASH_RE = /^0x[0-9a-f]{64}$/;

export class RecordFormatError extends Error {
  override name = "RecordFormatError";
}

function isNonNegInt(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

/** Throws RecordFormatError unless `r` is a well-formed AgentRecord with no extra keys. */
export function assertRecord(r: unknown): asserts r is AgentRecord {
  const fail = (m: string): never => {
    throw new RecordFormatError(m);
  };
  if (typeof r !== "object" || r === null || Array.isArray(r) || !isPlainObject(r))
    fail("record must be an object");
  const o = r as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!RECORD_KEYS.has(k)) fail(`unknown record key: ${k}`);
  for (const k of Object.keys(o)) {
    if (o[k] === undefined || o[k] === null)
      fail(`record key ${k} is ${String(o[k])} (omit it instead)`);
  }
  if (o.v !== 1) fail("v must be 1");
  if (o.kind !== "decision" && o.kind !== "outcome") fail("kind must be decision or outcome");
  if (typeof o.agent !== "string" || o.agent.length === 0) fail("agent must be a non-empty string");
  if (!isNonNegInt(o.seq)) fail("seq must be a non-negative integer");
  if (!isNonNegInt(o.ts)) fail("ts must be a non-negative integer");
  if (typeof o.prev !== "string" || !HASH_RE.test(o.prev))
    fail("prev must be 0x + 64 lowercase hex");
  if (o.seq === 0 && o.prev !== ZERO_HASH) fail("prev must be zero for seq 0");
  for (const k of ["tx", "ref"] as const) {
    if (k in o && (typeof o[k] !== "string" || !HASH_RE.test(o[k] as string)))
      fail(`${k} must be 0x + 64 lowercase hex`);
  }
  for (const k of ["status", "reason"] as const) {
    if (k in o && typeof o[k] !== "string") fail(`${k} must be a string`);
  }
  try {
    canonicalize(o as Json);
  } catch (e) {
    fail(e instanceof Error ? e.message : "not canonicalizable");
  }
}

export function canonicalRecord(record: AgentRecord): string {
  assertRecord(record);
  return canonicalize(record as unknown as Json);
}

/** keccak256(utf8(canonicalize(record))), lowercase hex. */
export function recordHash(record: AgentRecord): `0x${string}` {
  return keccak256(utf8(canonicalRecord(record)));
}

// ---------------------------------------------------------------- envelopes

export function signRecord(record: AgentRecord, alg: PqAlg, secretKey: Uint8Array): Envelope {
  const msg = utf8(canonicalRecord(record));
  const sig = pqSign(alg, secretKey, msg);
  return { r: record, alg, sig: toBase64(sig) };
}

/** Never throws. */
export function verifyEnvelope(env: Envelope, publicKey: Uint8Array): boolean {
  try {
    if (!isPqAlg(env.alg)) return false;
    const msg = utf8(canonicalRecord(env.r));
    const sig = fromBase64(env.sig);
    return pqVerify(env.alg, publicKey, msg, sig);
  } catch {
    return false;
  }
}

export function encodeEnvelope(env: Envelope): string {
  assertEnvelope(env);
  // Canonical form of the whole envelope (keys alg, r, sig in sorted order).
  return `{"alg":${JSON.stringify(env.alg)},"r":${canonicalRecord(env.r)},"sig":${JSON.stringify(env.sig)}}`;
}

export type EnvelopeErrorCode = "json" | "shape" | "record" | "alg" | "sig";

export class EnvelopeDecodeError extends Error {
  override name = "EnvelopeDecodeError";
  constructor(
    readonly code: EnvelopeErrorCode,
    message: string,
  ) {
    super(message);
  }
}

function assertEnvelope(v: unknown): asserts v is Envelope {
  if (typeof v !== "object" || v === null || Array.isArray(v))
    throw new EnvelopeDecodeError("shape", "envelope must be an object");
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).sort();
  if (keys.length !== 3 || keys[0] !== "alg" || keys[1] !== "r" || keys[2] !== "sig") {
    throw new EnvelopeDecodeError(
      "shape",
      `envelope keys must be exactly alg, r, sig; got ${keys.join(",")}`,
    );
  }
  if (!isPqAlg(o.alg)) throw new EnvelopeDecodeError("alg", `unsupported alg: ${String(o.alg)}`);
  if (typeof o.sig !== "string")
    throw new EnvelopeDecodeError("sig", "sig must be a base64 string");
  let sig: Uint8Array;
  try {
    sig = fromBase64(o.sig);
  } catch {
    throw new EnvelopeDecodeError("sig", "sig is not canonical base64");
  }
  if (sig.length !== PQ_SIZES[o.alg].signature) {
    throw new EnvelopeDecodeError(
      "sig",
      `sig must be ${PQ_SIZES[o.alg].signature} bytes for ${o.alg}`,
    );
  }
  try {
    assertRecord(o.r);
  } catch (e) {
    throw new EnvelopeDecodeError("record", e instanceof Error ? e.message : "bad record");
  }
}

/** Strict decode: throws EnvelopeDecodeError on anything unexpected (extra keys included). */
export function decodeEnvelope(str: string): Envelope {
  let v: unknown;
  try {
    v = JSON.parse(str);
  } catch {
    throw new EnvelopeDecodeError("json", "not valid JSON");
  }
  assertEnvelope(v);
  return v;
}

// ---------------------------------------------------------------- chain

export type ChainCheck = {
  index: number;
  /** -1 when the record is malformed. */
  seq: number;
  /** ZERO_HASH when the record is malformed. */
  hash: `0x${string}`;
  sigOk: boolean;
  prevOk: boolean;
  seqOk: boolean;
};

/**
 * Check a run of envelopes in order. Never throws.
 *
 * The first entry must be the genesis record (seq 0, prev = ZERO_HASH) unless `anchor`
 * gives the record that precedes it (for checking a tail of the log).
 * Each later entry must have seq = previous seq + 1 and prev = previous record's hash.
 * After a malformed entry, the next entry's seqOk and prevOk are false.
 */
export function verifyChain(
  envelopes: Envelope[],
  publicKey: Uint8Array,
  anchor?: { seq: number; hash: `0x${string}` },
): ChainCheck[] {
  const out: ChainCheck[] = [];
  let before: { seq: number; hash: string } | null | undefined = anchor ? { ...anchor } : undefined; // undefined = genesis expected, null = unknown (malformed)
  const list = Array.isArray(envelopes) ? envelopes : [];
  for (let index = 0; index < list.length; index++) {
    const env = list[index];
    let seq = -1;
    let hash: `0x${string}` = ZERO_HASH;
    let valid = false;
    let prev: unknown;
    try {
      const r = (env as Envelope | undefined)?.r;
      assertRecord(r);
      seq = r.seq;
      prev = r.prev;
      hash = recordHash(r);
      valid = true;
    } catch {
      valid = false;
    }
    let sigOk = false;
    try {
      sigOk = valid && verifyEnvelope(env, publicKey);
    } catch {
      sigOk = false;
    }
    let seqOk = false;
    let prevOk = false;
    if (valid) {
      if (before === undefined) {
        seqOk = seq === 0;
        prevOk = prev === ZERO_HASH;
      } else if (before !== null) {
        seqOk = seq === before.seq + 1;
        prevOk = prev === before.hash;
      }
    }
    out.push({ index, seq, hash, sigOk, prevOk, seqOk });
    before = valid ? { seq, hash } : null;
  }
  return out;
}
