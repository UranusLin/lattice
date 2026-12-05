/**
 * The /verify pipeline: ENS name -> profile -> pq key -> HCS log -> signatures + chain -> on-chain match.
 * Every dependency is injected; the page passes live clients, tests pass fakes.
 * Each step reports pending / running / ok / failed / skipped with a reason, and every
 * intermediate result stays on the state so the page can show it.
 */
import type { Address } from "viem";
import type { EnvelopeEntry } from "../agent/hcs-read";
import type { AgentProfile } from "../lib/ens/read";
import { parseLogPointer } from "../lib/ensip";
import {
  buildRows,
  checkEntries,
  logStats,
  type CheckedEntry,
  type LogRow,
  type LogStats,
} from "./log";

export type StepId = "resolve" | "key" | "log" | "signatures" | "onchain";
export type StepStatus = "pending" | "running" | "ok" | "failed" | "skipped";

export type Step = { id: StepId; label: string; status: StepStatus; detail?: string };

export const STEP_LABELS: Readonly<Record<StepId, string>> = {
  resolve: "Resolve the name on Sepolia ENS",
  key: "Read the post-quantum public key from ENS",
  log: "Fetch the decision log named by agent-log",
  signatures: "Verify every ML-DSA signature and the hash chain",
  onchain: "Match each action with the vault's event on Hedera",
};

export type TxEvent = {
  name: "Executed" | "Proposed";
  address: Address;
  recordHash: `0x${string}`;
  args: Record<string, string>;
};

export type TxEvidence =
  | { found: false }
  | {
      found: true;
      status: "success" | "reverted";
      from: Address;
      to: Address | null;
      events: TxEvent[];
    };

export type MatchState = "matched" | "mismatch" | "no-event" | "reverted" | "not-found" | "error";

export type OnchainMatch = {
  /** HCS sequence number of the outcome message. */
  hcsSeq: number;
  tx: `0x${string}`;
  /** Hash of the decision the outcome refers to: what the vault event must carry. */
  expected: `0x${string}` | null;
  state: MatchState;
  event?: TxEvent;
  evidence?: TxEvidence;
  /** Transaction sender equals the agent's address published on ENS (null when unknown). */
  senderMatches: boolean | null;
  note: string;
};

export type VerifySummary = LogStats & {
  chainIntact: boolean;
  actions: number;
  matched: number;
  mismatched: number;
  /** Records whose `agent` field is not this name. */
  otherAgent: number;
};

export type VerifyOutcome = "no-resolve" | "no-key" | "no-log" | "complete" | "error";

export type VerifyState = {
  name: string;
  steps: Step[];
  profile?: AgentProfile;
  topicId?: string;
  checked?: CheckedEntry[];
  rows?: LogRow[];
  matches: Record<number, OnchainMatch>;
  summary?: VerifySummary;
  outcome?: VerifyOutcome;
  done: boolean;
};

export type VerifyDeps = {
  resolve(name: string): Promise<AgentProfile>;
  readLog(topicId: string): Promise<EnvelopeEntry[]>;
  txEvidence(hash: `0x${string}`): Promise<TxEvidence>;
};

const errText = (e: unknown) =>
  (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 300);

export function initialState(name: string): VerifyState {
  return {
    name,
    steps: (Object.keys(STEP_LABELS) as StepId[]).map((id) => ({
      id,
      label: STEP_LABELS[id],
      status: "pending",
    })),
    matches: {},
    done: false,
  };
}

/** Compares one outcome's transaction with the vault events it emitted. */
export function matchOutcome(
  outcome: { hcsSeq: number; tx: `0x${string}`; ref: `0x${string}` | null; status?: string },
  evidence: TxEvidence,
  agentAddress: Address | null,
): OnchainMatch {
  const base = { hcsSeq: outcome.hcsSeq, tx: outcome.tx, expected: outcome.ref, evidence };
  if (!evidence.found)
    return {
      ...base,
      state: "not-found",
      senderMatches: null,
      note: "transaction not found on Hedera testnet",
    };
  const senderMatches = agentAddress
    ? evidence.from.toLowerCase() === agentAddress.toLowerCase()
    : null;
  if (evidence.status === "reverted") {
    // A revert is only consistent with an outcome that says it failed.
    if (outcome.status === "failed")
      return {
        ...base,
        state: "reverted",
        senderMatches,
        note: "the transaction reverted, as the outcome record says",
      };
    return {
      ...base,
      state: "mismatch",
      senderMatches,
      note: `the transaction reverted, but the outcome record says ${outcome.status ?? "nothing"}`,
    };
  }
  const ref = outcome.ref?.toLowerCase();
  const event = evidence.events.find((e) => ref && e.recordHash.toLowerCase() === ref);
  if (event)
    return {
      ...base,
      state: "matched",
      event,
      senderMatches,
      note: `${event.name} carries the decision's record hash`,
    };
  if (evidence.events.length > 0) {
    return {
      ...base,
      state: "mismatch",
      event: evidence.events[0],
      senderMatches,
      note: `${evidence.events[0].name} carries a different record hash`,
    };
  }
  return {
    ...base,
    state: "no-event",
    senderMatches,
    note: "the transaction emitted no Executed or Proposed event",
  };
}

async function pool<T>(items: T[], limit: number, fn: (t: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      await fn(item);
    }
  });
  await Promise.all(workers);
}

/**
 * Runs the pipeline, calling `emit` with a fresh state object after every change.
 * Never throws; a failure ends the run with `outcome` set and the failing step explained.
 */
export async function runVerify(
  rawName: string,
  deps: VerifyDeps,
  emit: (s: VerifyState) => void,
  signal?: { aborted: boolean },
): Promise<VerifyState> {
  const name = rawName.trim().toLowerCase();
  let s = initialState(name);
  const update = (patch: Partial<VerifyState>) => {
    s = { ...s, ...patch };
    if (!signal?.aborted) emit(s);
  };
  const step = (id: StepId, status: StepStatus, detail?: string) =>
    update({ steps: s.steps.map((x) => (x.id === id ? { ...x, status, detail } : x)) });
  const skipRest = (from: StepId[], why: string) => {
    for (const id of from) step(id, "skipped", why);
  };

  // 1. Resolve
  step("resolve", "running");
  let profile: AgentProfile;
  try {
    profile = await deps.resolve(name);
  } catch (e) {
    step("resolve", "failed", `Could not resolve: ${errText(e)}`);
    skipRest(["key", "log", "signatures", "onchain"], "needs a resolved name");
    update({ outcome: "error", done: true });
    return s;
  }
  update({ profile });
  if (!profile.resolver) {
    step("resolve", "failed", "This name does not resolve on Sepolia ENS: it has no resolver.");
    skipRest(["key", "log", "signatures", "onchain"], "needs a resolved name");
    update({ outcome: "no-resolve", done: true });
    return s;
  }
  step("resolve", "ok", "the name has a resolver");

  // 2. Key
  const key = profile.pqKey;
  if (key) step("key", "ok", `${key.alg}, ${key.publicKey.length} bytes`);
  else step("key", "failed", "This name has no pq-key record, so its log cannot be verified.");

  // 3. Log
  step("log", "running");
  const pointer = profile.texts["agent-log"];
  if (!pointer) {
    step("log", "failed", "This name has no agent-log record.");
    skipRest(["signatures", "onchain"], "no log to check");
    update({ outcome: key ? "no-log" : "no-key", done: true });
    return s;
  }
  let topicId: string;
  try {
    const p = parseLogPointer(pointer);
    if (p.network !== "testnet")
      throw new Error(`the log is on Hedera ${p.network}; this page reads testnet only`);
    topicId = p.topicId;
  } catch (e) {
    step("log", "failed", `agent-log is "${pointer}": ${errText(e)}`);
    skipRest(["signatures", "onchain"], "no log to check");
    update({ outcome: "no-log", done: true });
    return s;
  }
  update({ topicId });
  let entries: EnvelopeEntry[];
  try {
    entries = await deps.readLog(topicId);
  } catch (e) {
    step("log", "failed", `Mirror node read failed: ${errText(e)}`);
    skipRest(["signatures", "onchain"], "no log to check");
    update({ outcome: "error", done: true });
    return s;
  }
  step(
    "log",
    "ok",
    `topic ${topicId}: ${entries.length} message${entries.length === 1 ? "" : "s"} assembled`,
  );

  // 4. Signatures and chain
  const checked = checkEntries(entries, key ? key.publicKey : null);
  const rows = buildRows(checked);
  const stats = logStats(checked);
  const otherAgent = checked.filter((c) => c.envelope && c.envelope.r.agent !== name).length;
  update({ checked, rows });
  if (!key) {
    step(
      "signatures",
      "skipped",
      "no public key on ENS; the chain is shown but signatures are unverified",
    );
  } else if (stats.records === 0) {
    step(
      "signatures",
      stats.unreadable ? "failed" : "ok",
      stats.unreadable ? `${stats.unreadable} unreadable messages, no records` : "the log is empty",
    );
  } else {
    const bad = stats.records - stats.signaturesValid;
    const parts = [
      `${stats.signaturesValid} of ${stats.records} signatures valid`,
      stats.chainBroken ? `chain broken at ${stats.chainBroken} record(s)` : "chain intact",
    ];
    if (stats.unreadable) parts.push(`${stats.unreadable} unreadable`);
    if (otherAgent) parts.push(`${otherAgent} record(s) name another agent`);
    step(
      "signatures",
      bad || stats.chainBroken || stats.unreadable || otherAgent ? "failed" : "ok",
      parts.join("; "),
    );
  }

  // 5. On-chain
  const agentAddress = profile.addrHedera ?? profile.addr60;
  const outcomes = checked.filter((c) => c.envelope?.r.kind === "outcome" && c.envelope.r.tx);
  step(
    "onchain",
    "running",
    outcomes.length ? `checking ${outcomes.length} transaction(s)` : undefined,
  );
  const matches: Record<number, OnchainMatch> = {};
  await pool(outcomes, 4, async (c) => {
    if (signal?.aborted) return;
    const r = c.envelope!.r;
    const o = { hcsSeq: c.entry.sequenceNumber, tx: r.tx!, ref: r.ref ?? null, status: r.status };
    try {
      matches[o.hcsSeq] = matchOutcome(o, await deps.txEvidence(r.tx!), agentAddress);
    } catch (e) {
      matches[o.hcsSeq] = {
        hcsSeq: o.hcsSeq,
        tx: o.tx,
        expected: o.ref,
        state: "error",
        senderMatches: null,
        note: errText(e),
      };
    }
    update({ matches: { ...matches } });
  });
  const list = Object.values(matches);
  const matched = list.filter((m) => m.state === "matched").length;
  const expectedReverts = list.filter((m) => m.state === "reverted").length;
  const mismatched = list.filter(
    (m) => m.state === "mismatch" || m.state === "no-event" || m.state === "not-found",
  ).length;
  const errored = list.filter((m) => m.state === "error").length;
  const senderBad = list.filter((m) => m.senderMatches === false).length;
  if (outcomes.length === 0) step("onchain", "ok", "no outcome carries a transaction yet");
  else {
    const parts = [`${matched} of ${outcomes.length} matched`];
    if (expectedReverts) parts.push(`${expectedReverts} reverted`);
    if (mismatched) parts.push(`${mismatched} did not match`);
    if (errored) parts.push(`${errored} could not be read`);
    if (senderBad) parts.push(`${senderBad} sent by an address other than the agent's`);
    step("onchain", mismatched || errored || senderBad ? "failed" : "ok", parts.join("; "));
  }

  update({
    summary: {
      ...stats,
      chainIntact: stats.chainBroken === 0 && stats.unreadable === 0,
      actions: outcomes.length,
      matched,
      mismatched,
      otherAgent,
    },
    outcome: key ? "complete" : "no-key",
    done: true,
  });
  return s;
}

/** True only when every step finished ok. */
export function allStepsOk(s: VerifyState): boolean {
  return s.done && s.steps.every((x) => x.status === "ok");
}

export function summaryLine(sum: VerifySummary, keyed: boolean): string {
  const sig = keyed
    ? `${sum.signaturesValid} signature${sum.signaturesValid === 1 ? "" : "s"} valid`
    : "signatures not checked (no key)";
  const chain = sum.chainIntact ? "chain intact" : "chain broken";
  return `${sum.records} record${sum.records === 1 ? "" : "s"}, ${sig}, ${chain}, ${sum.matched} of ${sum.actions} action${sum.actions === 1 ? "" : "s"} matched on-chain`;
}
