/**
 * One agent tick (spec 5.2): read → decide → validate → route → record decision on HCS → act →
 * record outcome. Every dependency is injected so the whole flow runs under test with fakes.
 *
 * Invariants
 * - Nothing is sent to the vault unless the decision record reached HCS first.
 * - hold and invalid decisions are recorded too (decision + outcome).
 * - At most one tick per process at a time, and none while the latest decision on the topic has no
 *   outcome and is younger than IN_FLIGHT_SEC (another instance may be mid-tick).
 */
import { zeroAddress, type Address, type Hex } from "viem";
import { recordHash, ZERO_HASH, type AgentRecord, type Envelope, type Json } from "../lib/records";
import type { ActResult } from "./act";
import { validateDecision, type Asset, type DecisionInput, type DecisionModel } from "./decide";
import { HEDERA_TESTNET_CHAIN_ID } from "../lib/chain/hedera";
import { ONE_HBAR, type MarketSummary, type Trade, type VaultState } from "./feeds";
import type { EnvelopeEntry } from "./hcs-read";
import { bandFor, suggest } from "./mandate";
import { safeError } from "./errors";
import { routeDecision, type RouteResult } from "./route";

export const IN_FLIGHT_SEC = 5 * 60;
const RECENT_DECISIONS = 5;
const TAIL_ENVELOPES = 12;

export type TickDeps = {
  agentName: string;
  usdc: Address;
  fee: number;
  nowSec(): number;
  feeds: {
    readMarket(): Promise<MarketSummary>;
    readVault(): Promise<VaultState>;
    quote(args: {
      tokenIn: Address;
      tokenOut: Address;
      fee: number;
      amountIn: bigint;
    }): Promise<bigint>;
  };
  model: DecisionModel;
  hcs: {
    /** Latest envelopes on the topic, ascending. */
    readLatest(n: number): Promise<EnvelopeEntry[]>;
    submit(env: Envelope): Promise<{ sequenceNumber: number; transactionId: string }>;
  };
  act: {
    rebalance(trade: Trade, recordHash: Hex): Promise<ActResult>;
    propose(trade: Trade, recordHash: Hex): Promise<ActResult>;
  };
  sign(record: AgentRecord): Envelope;
  /** In-process memory of the last record written (mirror node lags a few seconds). */
  memory?: TickMemory;
};

export type TickMemory = { last?: { seq: number; hash: Hex; ts: number } };
const processMemory: TickMemory = {};

export type OutcomeStatus = "executed" | "proposed" | "held" | "deferred" | "invalid" | "failed";

export type TickResult =
  | { status: "busy" | "in_flight"; message: string }
  | { status: "hcs_failed"; message: string; decision: Json }
  | { status: "read_failed"; message: string; outcome?: { seq: number; hash: Hex; hcsSeq: number } }
  | {
      status: "done";
      decision: { seq: number; hash: Hex; hcsSeq: number; record: AgentRecord };
      outcome: {
        seq: number;
        hash: Hex;
        hcsSeq?: number;
        status: OutcomeStatus;
        tx?: Hex;
        reason?: string;
        proposalId?: string;
        submitError?: string;
      };
    };

let running = false;

/** Visible for tests. */
export function _resetTickLock() {
  running = false;
}

export async function runTick(deps: TickDeps): Promise<TickResult> {
  if (running) return { status: "busy", message: "a tick is already running in this process" };
  running = true;
  try {
    return await tick(deps);
  } finally {
    running = false;
  }
}

/** Error text for records and responses: no URLs or request bodies (see errors.ts). */
const errMsg = safeError;

/** Chain head from the topic tail, preferring the in-memory record when it is newer. */
export function chainHead(
  tail: EnvelopeEntry[],
  memory: TickMemory,
): { seq: number; hash: Hex } | null {
  let head: { seq: number; hash: Hex } | null = null;
  for (let i = tail.length - 1; i >= 0; i--) {
    const e = tail[i];
    if (e.envelope) {
      head = { seq: e.envelope.r.seq, hash: recordHash(e.envelope.r) };
      break;
    }
  }
  const m = memory.last;
  if (m && (!head || m.seq > head.seq)) return { seq: m.seq, hash: m.hash };
  return head;
}

/** The latest decision on the tail that has no outcome referring to it, if younger than IN_FLIGHT_SEC. */
export function inFlightDecision(tail: EnvelopeEntry[], nowSec: number): AgentRecord | null {
  const records = tail.flatMap((e) => (e.envelope ? [e.envelope.r] : []));
  for (let i = records.length - 1; i >= 0; i--) {
    const r = records[i];
    if (r.kind !== "decision") continue;
    const h = recordHash(r);
    const answered = records.slice(i + 1).some((o) => o.kind === "outcome" && o.ref === h);
    if (answered) return null;
    return nowSec - r.ts < IN_FLIGHT_SEC ? r : null;
  }
  return null;
}

function pct(frac: number, digits = 3): string {
  return (frac * 100).toFixed(digits);
}

function recentDecisions(tail: EnvelopeEntry[]): DecisionInput["recent"] {
  const records = tail.flatMap((e) => (e.envelope ? [e.envelope.r] : []));
  const out: DecisionInput["recent"] = [];
  for (const r of records) {
    if (r.kind !== "decision") continue;
    const d = (r.decision ?? {}) as Record<string, Json>;
    const h = recordHash(r);
    const outcome = records.find((o) => o.kind === "outcome" && o.ref === h);
    const action = typeof d.action === "string" ? d.action : "invalid";
    const summary =
      action === "rebalance"
        ? `sell ${String(d.amountIn)} ${String(d.sell)} for ${String(d.buy)}`
        : typeof d.rationale === "string"
          ? d.rationale.slice(0, 120)
          : "";
    out.push({ ts: r.ts, action, summary, ...(outcome?.status ? { status: outcome.status } : {}) });
  }
  return out.slice(-RECENT_DECISIONS);
}

export function buildInput(
  market: MarketSummary,
  vault: VaultState,
  usdcPerHbar: bigint,
  recent: DecisionInput["recent"],
  nowSec: number,
): DecisionInput {
  const band = bandFor(market.volatility, market.trend);
  const s = suggest(vault.hbar, vault.usdc, usdcPerHbar, band);
  const usdcInHbar = usdcPerHbar > 0n ? (vault.usdc * ONE_HBAR) / usdcPerHbar : 0n;
  const total = vault.hbar + usdcInHbar;
  const remaining =
    vault.policy.dailyLimit > vault.usedToday ? vault.policy.dailyLimit - vault.usedToday : 0n;
  const tc = vault.usdcConfig;
  const usdcRemaining = tc.dailyInLimit > tc.usedToday ? tc.dailyInLimit - tc.usedToday : 0n;
  return {
    now: nowSec,
    vault: `eip155:${HEDERA_TESTNET_CHAIN_ID}:${vault.address}`,
    market: {
      pair: "HBAR/USD",
      source: `chainlink:${market.feed}`,
      price: market.price,
      roundId: market.roundId.toString(),
      updatedAt: market.updatedAt,
      ageSec: market.ageSec,
      stale: market.stale,
      rounds: market.rounds.length,
      volatilityPct: pct(market.volatility),
      trendPct: pct(market.trend),
    },
    holdings: {
      hbar: vault.hbar.toString(),
      usdc: vault.usdc.toString(),
      poolUsdcPerHbar: usdcPerHbar.toString(),
      usdcValueInTinybars: usdcInHbar.toString(),
      hbarSharePct: total > 0n ? pct(Number(vault.hbar) / Number(total), 2) : "0.00",
    },
    band: {
      regime: band.regime,
      lowPct: pct(band.low, 1),
      centrePct: pct(band.centre, 1),
      highPct: pct(band.high, 1),
      deviationPct: pct(s.deviation, 2),
    },
    suggestion:
      s.action === "hold"
        ? { action: "hold" }
        : { action: "rebalance", sell: s.sell, buy: s.buy, amountIn: s.amountIn.toString() },
    policy: {
      maxPerTrade: vault.policy.maxPerTrade.toString(),
      dailyLimit: vault.policy.dailyLimit.toString(),
      usedToday: vault.usedToday.toString(),
      remainingToday: remaining.toString(),
      maxSlippageBps: vault.policy.maxSlippageBps,
      cooldownSec: vault.policy.cooldown,
      cooldownReadyAt:
        vault.lastRebalanceAt === 0 ? 0 : vault.lastRebalanceAt + vault.policy.cooldown,
      paused: vault.paused,
      agentExpiry: String(vault.agentExpiry),
      usdcAllowed: tc.allowed,
      usdcMaxInPerTrade: tc.maxInPerTrade.toString(),
      usdcDailyInLimit: tc.dailyInLimit.toString(),
      usdcUsedToday: tc.usedToday.toString(),
      usdcRemainingToday: usdcRemaining.toString(),
      poolFee: tc.fee,
    },
    recent,
  };
}

/** JSON-safe copy of whatever the model returned, for an invalid decision's record. */
function rawForRecord(raw: unknown): string {
  try {
    return (JSON.stringify(raw) ?? String(raw)).slice(0, 600);
  } catch {
    return String(raw).slice(0, 600);
  }
}

/**
 * The trade exactly as sent on-chain, every field a string, so a verifier can compare it with the
 * vault's `Executed` / `Proposed` event (addresses compare case-insensitively).
 */
export function tradeJson(t: Trade): { [k in keyof Trade]: string } {
  return {
    tokenIn: t.tokenIn,
    tokenOut: t.tokenOut,
    fee: String(t.fee),
    amountIn: t.amountIn.toString(),
    minOut: t.minOut.toString(),
    deadline: t.deadline.toString(),
  };
}

/** Invariant: an outcome that claims an on-chain action names its transaction. */
export function assertOutcome(r: AgentRecord): void {
  if ((r.status === "executed" || r.status === "proposed") && !r.tx) {
    throw new Error(`outcome ${r.status} without tx`);
  }
}

async function recordReadFailure(
  deps: TickDeps,
  memory: TickMemory,
  head: { seq: number; hash: Hex } | null,
  now: number,
  reason: string,
): Promise<TickResult> {
  const record: AgentRecord = {
    v: 1,
    kind: "outcome",
    agent: deps.agentName,
    seq: head ? head.seq + 1 : 0,
    ts: now,
    prev: head ? head.hash : ZERO_HASH,
    status: "failed",
    reason: reason.slice(0, 300),
  };
  const hash = recordHash(record);
  try {
    const sub = await deps.hcs.submit(deps.sign(record));
    memory.last = { seq: record.seq, hash, ts: now };
    return {
      status: "read_failed",
      message: reason,
      outcome: { seq: record.seq, hash, hcsSeq: sub.sequenceNumber },
    };
  } catch (e) {
    return {
      status: "read_failed",
      message: `${reason}; failure record not written: ${errMsg(e)}`,
    };
  }
}

async function tick(deps: TickDeps): Promise<TickResult> {
  const memory = deps.memory ?? processMemory;
  const now = deps.nowSec();

  // 0. Guard against another tick in flight (any instance), and find the chain head.
  const tail = await deps.hcs.readLatest(TAIL_ENVELOPES);
  const pending = inFlightDecision(tail, now);
  if (pending && !(memory.last && memory.last.seq > pending.seq)) {
    return {
      status: "in_flight",
      message: `decision seq ${pending.seq} has no outcome yet (${now - pending.ts}s old)`,
    };
  }
  const head = chainHead(tail, memory);

  // 1. Read. Nothing has been decided if this fails; the failure is still logged as an outcome
  //    record (no `ref`), per spec §6.
  let market: MarketSummary, vault: VaultState, usdcPerHbar: bigint, fee: number;
  try {
    [market, vault] = await Promise.all([deps.feeds.readMarket(), deps.feeds.readVault()]);
    // The vault pins the pool fee per token; deps.fee only covers a token that is not configured.
    fee = vault.usdcConfig.allowed ? vault.usdcConfig.fee : deps.fee;
    usdcPerHbar = await deps.feeds.quote({
      tokenIn: zeroAddress,
      tokenOut: deps.usdc,
      fee,
      amountIn: ONE_HBAR,
    });
  } catch (e) {
    return recordReadFailure(deps, memory, head, now, `read failed: ${errMsg(e)}`);
  }
  const input = buildInput(market, vault, usdcPerHbar, recentDecisions(tail), now);

  // 2. Decide. A model/API failure is a tick failure ("failed"), not an invalid decision.
  let raw: unknown;
  let modelError: string | null = null;
  try {
    raw = await deps.model.decide(input);
  } catch (e) {
    raw = undefined;
    modelError = errMsg(e);
  }
  if (
    modelError === null &&
    raw &&
    typeof raw === "object" &&
    typeof (raw as { modelError?: unknown }).modelError === "string"
  ) {
    modelError = (raw as { modelError: string }).modelError;
  }

  // 3. Validate, quote, route.
  const balances: Record<Asset, bigint> = { HBAR: vault.hbar, USDC: vault.usdc };
  const v = validateDecision(raw, { balances });
  let route: RouteResult | null = null;
  let quoteOut: bigint | null = null;
  let invalidReason: string | null =
    modelError !== null ? `model error: ${modelError}` : v.ok ? null : v.reason;
  if (v.ok && v.decision.action === "rebalance") {
    const d = v.decision;
    try {
      quoteOut = await deps.feeds.quote({
        tokenIn: d.sell === "HBAR" ? zeroAddress : deps.usdc,
        tokenOut: d.buy === "HBAR" ? zeroAddress : deps.usdc,
        fee,
        amountIn: BigInt(d.amountIn),
      });
      route = routeDecision({ decision: d, quoteOut, vault, nowSec: now });
      if (route.mode === "hold" && route.invalid) invalidReason = route.reason;
    } catch (e) {
      invalidReason = `quote failed: ${errMsg(e)}`;
    }
  } else if (v.ok) {
    route = routeDecision({ decision: v.decision, quoteOut: 0n, vault, nowSec: now });
  }

  // 4. Decision record (before acting).
  let decisionJson: Json;
  if (v.ok && invalidReason === null && route) {
    const d = v.decision;
    decisionJson = {
      action: d.action,
      sell: d.sell,
      buy: d.buy,
      amountIn: d.amountIn,
      rationale: d.rationale,
      confidence: d.confidence.toFixed(2),
      mode: route.mode,
      ...(quoteOut !== null ? { expectedOut: quoteOut.toString() } : {}),
      ...(route.trade
        ? { trade: tradeJson(route.trade), valueTinybars: route.value.toString() }
        : {}),
      ...(route.reason ? { routeReason: route.reason } : {}),
    };
  } else {
    decisionJson =
      modelError !== null
        ? { action: "error", reason: `model error: ${modelError}`.slice(0, 300) }
        : { action: "invalid", reason: invalidReason ?? "invalid", raw: rawForRecord(raw) };
  }
  const decisionRecord: AgentRecord = {
    v: 1,
    kind: "decision",
    agent: deps.agentName,
    seq: head ? head.seq + 1 : 0,
    ts: now,
    prev: head ? head.hash : ZERO_HASH,
    inputs: input as unknown as Json,
    decision: decisionJson,
  };
  const dHash = recordHash(decisionRecord);
  let dSub: { sequenceNumber: number };
  try {
    dSub = await deps.hcs.submit(deps.sign(decisionRecord));
  } catch (e) {
    return {
      status: "hcs_failed",
      message: `decision not recorded, no action taken: ${errMsg(e)}`,
      decision: decisionJson,
    };
  }
  memory.last = { seq: decisionRecord.seq, hash: dHash, ts: now };

  // 5. Act.
  let status: OutcomeStatus;
  let tx: Hex | undefined;
  let reason: string | undefined;
  let proposalId: bigint | undefined;
  if (modelError !== null) {
    status = "failed";
    reason = `model error: ${modelError}`;
  } else if (invalidReason !== null || !route) {
    status = "invalid";
    reason = invalidReason ?? "invalid";
  } else if (route.mode === "hold") {
    status = route.deferred ? "deferred" : "held";
    reason = route.reason;
  } else {
    let res: ActResult;
    try {
      res =
        route.mode === "rebalance"
          ? await deps.act.rebalance(route.trade, dHash)
          : await deps.act.propose(route.trade, dHash);
    } catch (e) {
      res = { status: "failed", error: errMsg(e) };
    }
    tx = res.hash;
    if (res.status === "success" && !res.hash) {
      status = "failed";
      reason = "the vault call reported success without a transaction hash";
    } else if (res.status === "success") {
      status = route.mode === "rebalance" ? "executed" : "proposed";
      proposalId = res.proposalId;
      if (route.mode === "propose") reason = route.reason;
    } else {
      status = "failed";
      reason = res.error ?? res.status;
    }
  }

  const outcomeRecord: AgentRecord = {
    v: 1,
    kind: "outcome",
    agent: deps.agentName,
    seq: decisionRecord.seq + 1,
    ts: deps.nowSec(),
    prev: dHash,
    ref: dHash,
    status,
    ...(tx ? { tx: tx.toLowerCase() as Hex } : {}),
    ...(reason ? { reason: reason.slice(0, 300) } : {}),
  };
  assertOutcome(outcomeRecord);
  const oHash = recordHash(outcomeRecord);
  let oSeq: number | undefined;
  let submitError: string | undefined;
  try {
    oSeq = (await deps.hcs.submit(deps.sign(outcomeRecord))).sequenceNumber;
    memory.last = { seq: outcomeRecord.seq, hash: oHash, ts: outcomeRecord.ts };
  } catch (e) {
    submitError = errMsg(e);
  }

  return {
    status: "done",
    decision: {
      seq: decisionRecord.seq,
      hash: dHash,
      hcsSeq: dSub.sequenceNumber,
      record: decisionRecord,
    },
    outcome: {
      seq: outcomeRecord.seq,
      hash: oHash,
      ...(oSeq !== undefined ? { hcsSeq: oSeq } : {}),
      status,
      ...(tx ? { tx } : {}),
      ...(reason ? { reason } : {}),
      ...(proposalId !== undefined ? { proposalId: proposalId.toString() } : {}),
      ...(submitError ? { submitError } : {}),
    },
  };
}
