import { describe, expect, it } from "vitest";
import { interpretTick } from "./tick";

describe("interpretTick", () => {
  it("rate limit uses retryAfter from the body, then the header", () => {
    expect(interpretTick(429, { status: "rate_limited", retryAfter: 312 })).toMatchObject({
      kind: "rate-limited",
      retryAfter: 312,
    });
    expect(interpretTick(429, {}, "40")).toMatchObject({ kind: "rate-limited", retryAfter: 40 });
    expect(interpretTick(429, null)).toMatchObject({ kind: "rate-limited", retryAfter: 600 });
  });
  it("busy and in flight", () => {
    expect(
      interpretTick(409, { status: "in_flight", message: "decision seq 4 has no outcome yet" }),
    ).toMatchObject({
      kind: "busy",
      message: "decision seq 4 has no outcome yet",
    });
  });
  it("a completed run", () => {
    const v = interpretTick(200, {
      status: "done",
      decision: {
        seq: 2,
        hcsSeq: 13,
        decision: { action: "rebalance", rationale: "Too much HBAR." },
      },
      outcome: { seq: 3, status: "proposed", tx: "0xabc", proposalId: "2" },
    });
    expect(v).toMatchObject({
      kind: "done",
      status: "proposed",
      action: "rebalance",
      rationale: "Too much HBAR.",
      tx: "0xabc",
      proposalId: "2",
      hcsSeq: 13,
    });
    expect(v.title).toMatch(/needs your approval/);
  });
  it("deferred is explained, not an error", () => {
    const v = interpretTick(200, {
      status: "done",
      decision: { decision: { action: "rebalance" } },
      outcome: { status: "deferred" },
    });
    expect(v).toMatchObject({ kind: "done", status: "deferred" });
    expect(v.title).toMatch(/cooldown/);
  });
  it("errors keep the server message", () => {
    expect(interpretTick(502, { status: "hcs_failed", message: "timeout" })).toMatchObject({
      kind: "error",
      message: "timeout",
    });
    expect(interpretTick(503, { status: "error", message: "missing env" }).title).toMatch(
      /not configured/,
    );
    expect(interpretTick(500, "oops")).toMatchObject({
      kind: "error",
      title: "The run failed (HTTP 500).",
    });
  });
});
