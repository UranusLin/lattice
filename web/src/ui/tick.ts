/** Interprets a POST /api/tick response for the "Run the agent now" button. */

export type TickView =
  | {
      kind: "done";
      title: string;
      status: string;
      action: string;
      rationale?: string;
      reason?: string;
      tx?: string;
      proposalId?: string;
      decisionSeq?: number;
      hcsSeq?: number;
    }
  | { kind: "rate-limited"; title: string; retryAfter: number }
  | { kind: "busy"; title: string; message: string }
  | { kind: "error"; title: string; message: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {};
const s = (v: unknown) => (typeof v === "string" ? v : undefined);
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

const OUTCOME_TITLE: Record<string, string> = {
  executed: "The agent rebalanced the vault.",
  proposed: "The agent proposed a trade above its limits. It needs your approval.",
  held: "The agent decided to hold.",
  invalid: "The agent's decision was invalid and nothing was sent.",
  failed: "The agent's action failed.",
  deferred: "The trade is within limits but the cooldown has not elapsed. Nothing was sent.",
};

export function interpretTick(
  httpStatus: number,
  body: unknown,
  retryAfterHeader?: string | null,
): TickView {
  const b = obj(body);
  const status = s(b.status);
  if (httpStatus === 429 || status === "rate_limited") {
    const fromBody = n(b.retryAfter);
    const fromHeader =
      retryAfterHeader && /^\d+$/.test(retryAfterHeader) ? Number(retryAfterHeader) : undefined;
    return {
      kind: "rate-limited",
      title: "The agent ran recently. Manual runs are limited to one per 10 minutes.",
      retryAfter: Math.max(0, fromBody ?? fromHeader ?? 600),
    };
  }
  if (status === "busy" || status === "in_flight") {
    return {
      kind: "busy",
      title: "The agent is already running.",
      message: s(b.message) ?? "Try again in a minute.",
    };
  }
  if (httpStatus === 200 && status === "done") {
    const o = obj(b.outcome);
    const d = obj(b.decision);
    const dd = obj(d.decision);
    const oStatus = s(o.status) ?? "unknown";
    return {
      kind: "done",
      title: OUTCOME_TITLE[oStatus] ?? `Outcome: ${oStatus}.`,
      status: oStatus,
      action: s(dd.action) ?? "unknown",
      rationale: s(dd.rationale),
      reason: s(o.reason) ?? s(dd.reason),
      tx: s(o.tx),
      proposalId: s(o.proposalId),
      decisionSeq: n(d.seq),
      hcsSeq: n(d.hcsSeq),
    };
  }
  if (status === "hcs_failed")
    return {
      kind: "error",
      title: "The decision could not be written to HCS, so nothing was done.",
      message: s(b.message) ?? "",
    };
  if (status === "read_failed")
    return {
      kind: "error",
      title: "The agent could not read the market or the vault.",
      message: s(b.message) ?? "",
    };
  if (httpStatus === 503)
    return {
      kind: "error",
      title: "The agent is not configured on this server.",
      message: s(b.message) ?? "",
    };
  return {
    kind: "error",
    title: `The run failed (HTTP ${httpStatus}).`,
    message: s(b.message) ?? "",
  };
}
