/**
 * The /verify pipeline: ENS name -> profile -> pq key -> HCS log -> signatures + chain -> on-chain match.
 * Every dependency is injected; the page passes live clients, tests pass fakes.
 * Each step reports pending / running / ok / failed / skipped with a reason, and every
 * intermediate result stays on the state so the page can show it.
 */
import type { Address } from "viem";
import type { EnvelopeEntry } from "../agent/hcs-read";
import type { AgentProfile } from "../lib/ens/read";
import type { AgentRecord } from "../lib/records";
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
/** `partial`: ran, nothing failed, but something could not be compared. Never counts as a pass. */
export type StepStatus = "pending" | "running" | "ok" | "partial" | "failed" | "skipped";

export type Step = { id: StepId; label: string; status: StepStatus; detail?: string };

export const STEP_LABELS: Readonly<Record<StepId, string>> = {
  resolve: "Resolve the name on Sepolia ENS",
  key: "Read the post-quantum public key from ENS",
  log: "Fetch the decision log named by agent-log",
  signatures: "Verify every ML-DSA signature and the hash chain",
  onchain: "Match each action with the vault named by agent-vault",
};

/** The vault the name publishes (`agent-vault`, CAIP-10). null: no record. undefined: not read. */
export type VaultRef = { chainId: bigint | number; address: Address };
export type VerifyProfile = AgentProfile & { vault?: VaultRef | null };

export type TradeRef = { tokenIn: Address; tokenOut: Address; amountIn: string };

export type TxEvent = {
  name: "Executed" | "Proposed";
  /** The contract that emitted the event. */
  address: Address;
  recordHash: `0x${string}`;
  /** The trade the event reports (Executed: its fields; Proposed: its `trade`). */
  trade?: TradeRef;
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

export type CheckResult = "ok" | "failed" | "n/a";
export type MatchCheck = { label: string; result: CheckResult; detail: string };

export type MatchState =
  "matched" | "not-comparable" | "mismatch" | "reverted" | "not-found" | "missing-tx" | "error";

export type OnchainMatch = {
  /** HCS sequence number of the outcome message. */
  hcsSeq: number;
  tx: `0x${string}` | null;
  /** Hash of the decision the outcome refers to: what the vault event must carry. */
  expected: `0x${string}` | null;
  state: MatchState;
  /** Every comparison made, in order, with what was compared. */
  checks: MatchCheck[];
  event?: TxEvent;
  evidence?: TxEvidence;
  note: string;
};

export type VerifySummary = LogStats & {
  chainIntact: boolean;
  actions: number;
  matched: number;
  mismatched: number;
  notComparable: number;
  /** Records whose `agent` field is not this name. */
  otherAgent: number;
};

export type VerifyOutcome = "no-resolve" | "no-key" | "no-log" | "complete" | "error";

export type VerifyState = {
  name: string;
  steps: Step[];
  profile?: VerifyProfile;
  topicId?: string;
  checked?: CheckedEntry[];
  rows?: LogRow[];
  matches: Record<number, OnchainMatch>;
  summary?: VerifySummary;
  outcome?: VerifyOutcome;
  done: boolean;
};

export type VerifyDeps = {
  resolve(name: string): Promise<VerifyProfile>;
  /** Whether the topic exists on the mirror node (a missing topic reads as an empty log otherwise). */
  topicExists(topicId: string): Promise<boolean>;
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

// ---------------------------------------------------------------- on-chain match

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const eqAddr = (a: string | null | undefined, b: string | null | undefined) =>
  !!a && !!b && a.toLowerCase() === b.toLowerCase();
const short = (a: string) => (a.length > 14 ? `${a.slice(0, 8)}…${a.slice(-4)}` : a);

/** Parses CAIP-10 `eip155:<chainId>:<address>`; null when it is not one. */
export function parseCaip10(v: unknown): VaultRef | null {
  if (typeof v !== "string") return null;
  const m = /^eip155:(\d+):(0x[0-9a-fA-F]{40})$/.exec(v.trim());
  return m ? { chainId: BigInt(m[1]), address: m[2] as Address } : null;
}

/** The trade a decision record says it sent (`decision.trade`, amounts as strings). */
export function decisionTrade(decision: AgentRecord | undefined): Partial<TradeRef> | null {
  if (!decision) return null;
  const t = obj(obj(decision.decision).trade);
  if (Object.keys(t).length === 0) return null;
  return {
    tokenIn: typeof t.tokenIn === "string" ? (t.tokenIn as Address) : undefined,
    tokenOut: typeof t.tokenOut === "string" ? (t.tokenOut as Address) : undefined,
    amountIn: typeof t.amountIn === "string" ? t.amountIn : undefined,
  };
}

export type MatchInput = {
  hcsSeq: number;
  tx: `0x${string}` | null;
  ref: `0x${string}` | null;
  status?: string;
  /** The decision record the outcome refers to, when it is in the log. */
  decision?: AgentRecord;
};

/**
 * Compares one outcome with its transaction. The vault and the agent's address come from the ENS
 * name, never from this site. Every comparison is listed in `checks`; one failure is a mismatch,
 * and a value that cannot be compared (older records) makes the match `not-comparable`, not a pass.
 */
export function matchOutcome(
  o: MatchInput,
  evidence: TxEvidence | null,
  ctx: { vault: Address | null; agent: Address | null },
): OnchainMatch {
  const base = { hcsSeq: o.hcsSeq, tx: o.tx, expected: o.ref, ...(evidence ? { evidence } : {}) };
  if (!o.tx) {
    return {
      ...base,
      state: "missing-tx",
      checks: [
        {
          label: "transaction",
          result: "failed",
          detail: `the outcome says ${o.status} but names no transaction`,
        },
      ],
      note: `the outcome says ${o.status} but names no transaction`,
    };
  }
  if (!evidence || !evidence.found) {
    return {
      ...base,
      state: "not-found",
      checks: [{ label: "transaction", result: "failed", detail: "not found on Hedera testnet" }],
      note: "transaction not found on Hedera testnet",
    };
  }
  const checks: MatchCheck[] = [];
  const add = (label: string, result: CheckResult, detail: string) =>
    checks.push({ label, result, detail });

  // Who sent it, and to what.
  if (!ctx.agent)
    add(
      "sender is the agent",
      "failed",
      "the name publishes no Hedera address, so the sender cannot be checked",
    );
  else
    add(
      "sender is the agent",
      eqAddr(evidence.from, ctx.agent) ? "ok" : "failed",
      `sent by ${short(evidence.from)}; the name's Hedera address is ${short(ctx.agent)}`,
    );
  if (!ctx.vault) add("sent to the vault", "failed", "the name publishes no agent-vault record");
  else
    add(
      "sent to the vault",
      eqAddr(evidence.to, ctx.vault) ? "ok" : "failed",
      `sent to ${evidence.to ? short(evidence.to) : "contract creation"}; agent-vault is ${short(ctx.vault)}`,
    );

  // The decision names its vault (newer records).
  const declared = parseCaip10(obj(o.decision?.inputs).vault);
  if (!o.decision) add("decision names the vault", "n/a", "the decision record is not in the log");
  else if (!declared) add("decision names the vault", "n/a", "older record: no inputs.vault");
  else if (!ctx.vault)
    add("decision names the vault", "failed", "no agent-vault record to compare with");
  else
    add(
      "decision names the vault",
      eqAddr(declared.address, ctx.vault) && BigInt(declared.chainId) === 296n ? "ok" : "failed",
      `decision says eip155:${declared.chainId}:${short(declared.address)}`,
    );

  // Any failed check makes the whole match a mismatch, whatever the caller concluded.
  const done = (state: MatchState, note: string, event?: TxEvent): OnchainMatch => {
    const failed = checks.some((c) => c.result === "failed");
    return {
      ...base,
      state: failed ? "mismatch" : state,
      checks,
      note: failed ? firstFailure(checks) : note,
      ...(event ? { event } : {}),
    };
  };

  if (evidence.status === "reverted") {
    if (o.status === "failed") {
      add("result", "ok", "the transaction reverted, as the outcome record says");
      return done("reverted", "the transaction reverted, as the outcome record says");
    }
    add(
      "result",
      "failed",
      `the transaction reverted, but the outcome record says ${o.status ?? "nothing"}`,
    );
    return done(
      "mismatch",
      `the transaction reverted, but the outcome record says ${o.status ?? "nothing"}`,
    );
  }

  // The event: from the vault, carrying the decision's hash.
  const ref = o.ref?.toLowerCase();
  const withHash = evidence.events.filter((e) => ref && e.recordHash.toLowerCase() === ref);
  const fromVault = withHash.find((e) => eqAddr(e.address, ctx.vault));
  const event = fromVault ?? withHash[0] ?? evidence.events[0];
  if (!o.ref)
    add(
      "event carries the decision hash",
      "failed",
      "the outcome does not say which decision it belongs to",
    );
  else if (withHash.length === 0)
    add(
      "event carries the decision hash",
      "failed",
      evidence.events.length
        ? `${evidence.events[0].name} carries a different record hash`
        : "no Executed or Proposed event",
    );
  else add("event carries the decision hash", "ok", `${event.name}.recordHash = ${short(o.ref)}`);
  if (withHash.length > 0)
    add(
      "event emitted by the vault",
      fromVault ? "ok" : "failed",
      fromVault
        ? `emitted by ${short(fromVault.address)}`
        : ctx.vault
          ? `emitted by ${short(withHash[0].address)}, not the vault`
          : `emitted by ${short(withHash[0].address)}; no agent-vault record to compare with`,
    );
  if (event && (o.status === "executed" || o.status === "proposed")) {
    const want = o.status === "executed" ? "Executed" : "Proposed";
    add(
      "event kind",
      event.name === want ? "ok" : "failed",
      `${event.name} for an outcome that says ${o.status}`,
    );
  }

  // The trade itself.
  const dt = decisionTrade(o.decision);
  const et = (fromVault ?? event)?.trade;
  if (!dt)
    add(
      "trade",
      "n/a",
      o.decision
        ? "older record: the decision has no trade fields"
        : "the decision record is not in the log",
    );
  else if (!et) add("trade", "n/a", "the event carries no trade fields");
  else {
    for (const f of ["tokenIn", "tokenOut", "amountIn"] as const) {
      const a = dt[f];
      const b = et[f];
      if (a === undefined) add(f, "n/a", "not in the decision record");
      else {
        const same = f === "amountIn" ? a === b : eqAddr(a, b);
        add(
          f,
          same ? "ok" : "failed",
          `decision ${f === "amountIn" ? a : short(a)}, event ${f === "amountIn" ? b : short(b)}`,
        );
      }
    }
  }

  if (checks.some((c) => c.result === "n/a"))
    return done(
      "not-comparable",
      "matched where comparable; some values could not be compared",
      event,
    );
  return done(
    "matched",
    `${event?.name ?? "event"} from the vault carries this decision and its trade`,
    event,
  );
}

function firstFailure(checks: MatchCheck[]): string {
  const f = checks.find((c) => c.result === "failed");
  return f ? `${f.label}: ${f.detail}` : "mismatch";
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
  let profile: VerifyProfile;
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
    if (!(await deps.topicExists(topicId))) {
      step("log", "failed", `Topic ${topicId} does not exist on Hedera testnet.`);
      skipRest(["signatures", "onchain"], "no log to check");
      update({ outcome: "no-log", done: true });
      return s;
    }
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
  // The whole topic is read, so the first record must be the genesis record.
  const checked = checkEntries(entries, key ? key.publicKey : null, { requireGenesis: true });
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
      "failed",
      stats.unreadable
        ? `no signed records on this topic (${stats.unreadable} unreadable messages)`
        : "no signed records on this topic",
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

  // 5. On-chain: every outcome that names a transaction or claims one.
  const vault = profile.vault?.address ?? null;
  const agent = profile.addrHedera ?? null;
  const decisions = new Map<string, AgentRecord>();
  for (const c of checked)
    if (c.envelope?.r.kind === "decision" && c.hash) decisions.set(c.hash, c.envelope.r);
  const outcomes = checked.filter((c) => {
    const r = c.envelope?.r;
    return r?.kind === "outcome" && (!!r.tx || r.status === "executed" || r.status === "proposed");
  });
  const noVault =
    profile.vault === null || profile.vault === undefined
      ? "This name has no agent-vault record, so its actions cannot be tied to a vault."
      : BigInt(profile.vault.chainId) !== 296n
        ? `agent-vault names chain ${profile.vault.chainId}; this page checks Hedera testnet (296).`
        : null;
  step("onchain", "running", outcomes.length ? `checking ${outcomes.length} action(s)` : undefined);
  const matches: Record<number, OnchainMatch> = {};
  await pool(outcomes, 4, async (c) => {
    if (signal?.aborted) return;
    const r = c.envelope!.r;
    const input: MatchInput = {
      hcsSeq: c.entry.sequenceNumber,
      tx: r.tx ?? null,
      ref: r.ref ?? null,
      status: r.status,
      decision: r.ref ? decisions.get(r.ref) : undefined,
    };
    try {
      const evidence = r.tx ? await deps.txEvidence(r.tx) : null;
      matches[input.hcsSeq] = matchOutcome(input, evidence, {
        vault: noVault ? null : vault,
        agent,
      });
    } catch (e) {
      matches[input.hcsSeq] = {
        hcsSeq: input.hcsSeq,
        tx: input.tx,
        expected: input.ref,
        state: "error",
        checks: [{ label: "transaction", result: "failed", detail: errText(e) }],
        note: errText(e),
      };
    }
    update({ matches: { ...matches } });
  });
  const list = Object.values(matches);
  const matched = list.filter((m) => m.state === "matched").length;
  const notComparable = list.filter((m) => m.state === "not-comparable").length;
  const expectedReverts = list.filter((m) => m.state === "reverted").length;
  const mismatched = list.filter((m) =>
    ["mismatch", "not-found", "missing-tx"].includes(m.state),
  ).length;
  const errored = list.filter((m) => m.state === "error").length;
  if (noVault) {
    step("onchain", "failed", noVault);
  } else if (outcomes.length === 0) {
    step("onchain", "skipped", "no actions to match: no outcome names a transaction");
  } else {
    const parts = [`${matched} of ${outcomes.length} matched`];
    if (notComparable) parts.push(`${notComparable} not comparable (older records)`);
    if (expectedReverts) parts.push(`${expectedReverts} reverted as recorded`);
    if (mismatched) parts.push(`${mismatched} did not match`);
    if (errored) parts.push(`${errored} could not be read`);
    step(
      "onchain",
      mismatched || errored
        ? "failed"
        : notComparable || matched + expectedReverts < outcomes.length
          ? "partial"
          : "ok",
      parts.join("; "),
    );
  }

  update({
    summary: {
      ...stats,
      chainIntact: stats.records > 0 && stats.chainBroken === 0 && stats.unreadable === 0,
      actions: outcomes.length,
      matched,
      mismatched,
      notComparable,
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

/** The green verdict: every step passed and at least one signed record was verified. */
export function allPassed(s: VerifyState): boolean {
  return allStepsOk(s) && (s.summary?.signaturesValid ?? 0) >= 1;
}

export function summaryLine(sum: VerifySummary, keyed: boolean): string {
  const sig = keyed
    ? `${sum.signaturesValid} signature${sum.signaturesValid === 1 ? "" : "s"} valid`
    : "signatures not checked (no key)";
  const chain = sum.chainIntact ? "chain intact" : "chain broken";
  return `${sum.records} record${sum.records === 1 ? "" : "s"}, ${sig}, ${chain}, ${sum.matched} of ${sum.actions} action${sum.actions === 1 ? "" : "s"} matched on-chain`;
}
