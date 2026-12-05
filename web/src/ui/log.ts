/**
 * Decision log: checks every envelope (ML-DSA signature + hash chain) and pairs each decision
 * with the outcome that refers to it. Pure; the hooks and the verify page feed it mirror entries.
 */
import type { EnvelopeEntry } from "../agent/hcs-read";
import {
  recordHash,
  verifyChain,
  type AgentRecord,
  type ChainCheck,
  type Envelope,
} from "../lib/records";
import type { Asset } from "./format";

export type SigState = "verified" | "failed" | "unverified";
export type LinkState = "intact" | "broken" | "window-start" | "unchecked";

export type CheckedEntry = {
  entry: EnvelopeEntry;
  /** Present for decoded entries. */
  envelope?: Envelope;
  hash?: `0x${string}`;
  sig: SigState;
  /** The record's link to the one before it (`seq` + `prev`). */
  link: LinkState;
  /** A reason for a failed link, in words. */
  linkNote?: string;
};

export type CheckOptions = {
  /** The record that precedes the first entry (checking a tail of the log). */
  anchor?: { seq: number; hash: `0x${string}` };
  /**
   * The entries are the whole log (the verify page): the first record must be the genesis record,
   * and a log that starts anywhere else is a broken chain. Without it (the dashboard's window), a
   * first record that is not genesis is labelled "window-start" and not counted either way.
   */
  requireGenesis?: boolean;
};

/**
 * Checks decoded entries in order. With no key every signature is "unverified".
 * Undecodable entries cannot be checked; the record after one shows a broken link.
 */
export function checkEntries(
  entries: EnvelopeEntry[],
  publicKey: Uint8Array | null,
  opts: CheckOptions = {},
): CheckedEntry[] {
  const { anchor, requireGenesis = false } = opts;
  const decoded = entries.filter((e): e is EnvelopeEntry & { envelope: Envelope } => !!e.envelope);
  let checks: ChainCheck[];
  let windowStart = false;
  const first = decoded[0]?.envelope.r;
  if (!anchor && !requireGenesis && first && first.seq !== 0) {
    windowStart = true;
    // Chain the rest from the first record we have.
    const rest = verifyChain(
      decoded.slice(1).map((e) => e.envelope),
      publicKey ?? new Uint8Array(0),
      { seq: first.seq, hash: safeHash(first) },
    );
    const head = verifyChain([decoded[0].envelope], publicKey ?? new Uint8Array(0), {
      seq: first.seq - 1,
      hash: first.prev,
    });
    checks = [...head, ...rest];
  } else {
    checks = verifyChain(
      decoded.map((e) => e.envelope),
      publicKey ?? new Uint8Array(0),
      anchor,
    );
  }
  const byIndex = new Map<EnvelopeEntry, ChainCheck>();
  decoded.forEach((e, i) => byIndex.set(e, checks[i]));
  return entries.map((entry, i): CheckedEntry => {
    const c = byIndex.get(entry);
    if (!c || !entry.envelope)
      return { entry, sig: publicKey ? "failed" : "unverified", link: "unchecked" };
    const sig: SigState = publicKey ? (c.sigOk ? "verified" : "failed") : "unverified";
    let link: LinkState;
    let linkNote: string | undefined;
    if (windowStart && entry === decoded[0]) {
      link = "window-start";
      linkNote = "first record in this window; the record before it was not loaded";
    } else if (c.prevOk && c.seqOk) {
      link = "intact";
    } else {
      link = "broken";
      const prevEntry = entries[i - 1];
      if (prevEntry && !prevEntry.envelope)
        linkNote = "the message before this one could not be decoded";
      else if (!c.seqOk)
        linkNote =
          c.seq === 0
            ? "seq 0 must be the first record"
            : entry === decoded[0] && !anchor
              ? `the log starts at seq ${c.seq}, not 0: the earlier records are missing`
              : "a record is missing before this one (seq gap)";
      else linkNote = "prev does not match the hash of the previous record";
    }
    return { entry, envelope: entry.envelope, hash: c.hash, sig, link, linkNote };
  });
}

function safeHash(r: AgentRecord): `0x${string}` {
  try {
    return recordHash(r);
  } catch {
    return `0x${"00".repeat(32)}`;
  }
}

// ---------------------------------------------------------------- rows

export type RowAction =
  "hold" | "rebalance" | "proposal" | "deferred" | "invalid" | "failed" | "pending" | "unreadable";

export type AmountRef = { asset: Asset; base: string };

export type LogRow = {
  key: string;
  decision?: CheckedEntry;
  outcome?: CheckedEntry;
  /** For an undecodable message. */
  unreadable?: CheckedEntry;
  action: RowAction;
  /** What the decision meant to do, when the outcome overrides it (e.g. a failed rebalance). */
  intended?: RowAction;
  ts: number | null;
  rationale?: string;
  reason?: string;
  sell?: AmountRef;
  buyAsset?: Asset;
  expectedOut?: AmountRef;
  confidence?: string;
  tx?: `0x${string}`;
  outcomeStatus?: string;
  /** Combined signature state of the row's records. */
  sig: SigState;
  /** Combined chain state of the row's records. */
  link: LinkState;
  /** HCS sequence number of the first message of the row (for links). */
  hcsSeq: number;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const asset = (v: unknown): Asset | undefined => (v === "HBAR" || v === "USDC" ? v : undefined);
const intStr = (v: unknown): string | undefined =>
  typeof v === "string" && /^\d+$/.test(v) ? v : undefined;

/** What a decision record says it decided. */
export function decisionAction(r: AgentRecord): RowAction {
  const d = obj(r.decision);
  if (d.action === "error") return "failed";
  if (d.action === "invalid") return "invalid";
  if (d.mode === "rebalance") return "rebalance";
  if (d.mode === "propose") return "proposal";
  if (d.action === "hold" || d.mode === "hold") return "hold";
  if (d.action === "rebalance") return "rebalance";
  return "invalid";
}

function combineSig(parts: CheckedEntry[]): SigState {
  if (parts.some((p) => p.sig === "failed")) return "failed";
  if (parts.length > 0 && parts.every((p) => p.sig === "verified")) return "verified";
  return "unverified";
}

function combineLink(parts: CheckedEntry[]): LinkState {
  if (parts.some((p) => p.link === "broken")) return "broken";
  if (parts.some((p) => p.link === "window-start")) return "window-start";
  if (parts.length > 0 && parts.every((p) => p.link === "intact")) return "intact";
  return "unchecked";
}

function fromDecision(row: LogRow, r: AgentRecord): void {
  const d = obj(r.decision);
  row.rationale = str(d.rationale);
  row.reason = str(d.reason) ?? str(d.routeReason);
  row.confidence = str(d.confidence);
  const sell = asset(d.sell);
  const buy = asset(d.buy);
  const amountIn = intStr(d.amountIn);
  if (row.action === "rebalance" || row.action === "proposal") {
    if (sell && amountIn) row.sell = { asset: sell, base: amountIn };
    if (buy) row.buyAsset = buy;
    const out = intStr(d.expectedOut);
    if (buy && out) row.expectedOut = { asset: buy, base: out };
  }
}

/** Rows newest first. Each decision is paired with the outcome whose `ref` is the decision's hash. */
export function buildRows(checked: CheckedEntry[]): LogRow[] {
  const rows: LogRow[] = [];
  const byHash = new Map<string, LogRow>();
  for (const c of checked) {
    const seqKey = `hcs-${c.entry.sequenceNumber}`;
    if (!c.envelope) {
      rows.push({
        key: seqKey,
        unreadable: c,
        action: "unreadable",
        ts: null,
        reason: c.entry.error,
        sig: c.sig,
        link: "unchecked",
        hcsSeq: c.entry.sequenceNumber,
      });
      continue;
    }
    const r = c.envelope.r;
    if (r.kind === "decision") {
      const row: LogRow = {
        key: seqKey,
        decision: c,
        action: decisionAction(r),
        ts: r.ts,
        sig: c.sig,
        link: c.link,
        hcsSeq: c.entry.sequenceNumber,
      };
      fromDecision(row, r);
      rows.push(row);
      if (c.hash) byHash.set(c.hash, row);
      continue;
    }
    // outcome
    const target = r.ref ? byHash.get(r.ref) : undefined;
    if (target && !target.outcome) {
      target.outcome = c;
      target.tx = r.tx;
      target.outcomeStatus = r.status;
      if (r.status === "failed") {
        target.intended = target.action;
        target.action = "failed";
        target.reason = r.reason ?? target.reason;
      } else if (r.status === "invalid") {
        target.action = "invalid";
        target.reason = r.reason ?? target.reason;
      } else if (r.status === "deferred") {
        // Within limits but in cooldown: nothing was sent.
        target.intended = target.action;
        target.action = "deferred";
        target.reason = r.reason ?? target.reason;
      }
      const parts = [target.decision!, c];
      target.sig = combineSig(parts);
      target.link = combineLink(parts);
      continue;
    }
    rows.push({
      key: seqKey,
      outcome: c,
      action: r.status === "failed" ? "failed" : r.status === "invalid" ? "invalid" : "failed",
      ts: r.ts,
      reason:
        r.reason ?? (r.ref ? "outcome refers to a decision that is not in this window" : undefined),
      tx: r.tx,
      outcomeStatus: r.status,
      sig: c.sig,
      link: c.link,
      hcsSeq: c.entry.sequenceNumber,
    });
  }
  // A decision with no outcome yet.
  for (const row of rows) {
    if (row.decision && !row.outcome && row.action !== "failed" && row.action !== "invalid") {
      row.intended = row.action;
      row.action = "pending";
    }
  }
  return rows.reverse();
}

export const ACTION_LABEL: Readonly<Record<RowAction, string>> = {
  hold: "Hold",
  rebalance: "Rebalance",
  proposal: "Proposal",
  invalid: "Invalid",
  failed: "Failed",
  deferred: "Deferred (cooldown)",
  pending: "No outcome yet",
  unreadable: "Unreadable",
};

export type LogStats = {
  records: number;
  signaturesValid: number;
  unreadable: number;
  chainBroken: number;
  windowStart: boolean;
};

export function logStats(checked: CheckedEntry[]): LogStats {
  return {
    records: checked.filter((c) => c.envelope).length,
    signaturesValid: checked.filter((c) => c.sig === "verified").length,
    unreadable: checked.filter((c) => !c.envelope).length,
    chainBroken: checked.filter((c) => c.link === "broken").length,
    windowStart: checked.some((c) => c.link === "window-start"),
  };
}
