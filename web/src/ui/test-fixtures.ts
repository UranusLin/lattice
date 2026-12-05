/** Test helpers: a signed agent log built with a throwaway ML-DSA-65 key. Not imported by app code. */
import type { EnvelopeEntry } from "../agent/hcs-read";
import { generateKey } from "../lib/pq";
import {
  recordHash,
  signRecord,
  ZERO_HASH,
  type AgentRecord,
  type Envelope,
  type Json,
} from "../lib/records";

export const AGENT = "treasurer.example.eth";

export function testKey(seedByte = 7) {
  return generateKey("ML-DSA-65", new Uint8Array(32).fill(seedByte));
}

export type Draft = Omit<AgentRecord, "v" | "agent" | "seq" | "prev"> & { prev?: `0x${string}` };

/** Signs drafts in order, chaining seq/prev. Returns envelopes and their hashes. */
export function signLog(
  drafts: Draft[],
  secretKey: Uint8Array,
  startSeq = 0,
  startPrev: `0x${string}` = ZERO_HASH,
) {
  const envelopes: Envelope[] = [];
  const hashes: `0x${string}`[] = [];
  let prev = startPrev;
  drafts.forEach((d, i) => {
    const r: AgentRecord = {
      v: 1,
      agent: AGENT,
      seq: startSeq + i,
      ...d,
      prev: d.prev ?? prev,
    } as AgentRecord;
    const env = signRecord(r, "ML-DSA-65", secretKey);
    envelopes.push(env);
    const h = recordHash(r);
    hashes.push(h);
    prev = h;
  });
  return { envelopes, hashes };
}

export function toEntries(envelopes: Envelope[], firstHcsSeq = 1): EnvelopeEntry[] {
  return envelopes.map((envelope, i) => ({
    sequenceNumber: firstHcsSeq + i * 6,
    lastSequenceNumber: firstHcsSeq + i * 6 + 5,
    consensusTimestamp: `${1796447300 + i}.000000001`,
    envelope,
  }));
}

export const holdDecision = (ts: number): Draft => ({
  kind: "decision",
  ts,
  inputs: { note: "x" },
  decision: {
    action: "hold",
    sell: "HBAR",
    buy: "USDC",
    amountIn: "0",
    rationale: "Within band.",
    confidence: "0.90",
    mode: "hold",
  } as Json,
});

export const USDC = "0x0000000000000000000000000000000000001549";
export const HBAR_ZERO = "0x0000000000000000000000000000000000000000";

/**
 * A rebalance decision. With `trade`, it carries `decision.trade` and `inputs.vault` (the newer
 * record format); without, it looks like the older records that lack them.
 */
export const rebalanceDecision = (
  ts: number,
  mode: "rebalance" | "propose" = "rebalance",
  newer?: { vault: string; amountIn?: string },
): Draft => ({
  kind: "decision",
  ts,
  ...(newer ? { inputs: { vault: `eip155:296:${newer.vault}` } } : {}),
  decision: {
    action: "rebalance",
    sell: "HBAR",
    buy: "USDC",
    amountIn: "100000000",
    expectedOut: "1964079",
    rationale: "HBAR share above band.",
    confidence: "0.80",
    mode,
    ...(newer
      ? {
          trade: {
            tokenIn: HBAR_ZERO,
            tokenOut: USDC,
            fee: 3000,
            amountIn: newer.amountIn ?? "100000000",
            minOut: "1900000",
            deadline: ts + 600,
          },
        }
      : {}),
  } as Json,
});

export const outcome = (
  ts: number,
  ref: `0x${string}`,
  status: string,
  extra: Partial<AgentRecord> = {},
): Draft => ({
  kind: "outcome",
  ts,
  ref,
  status,
  ...extra,
});
