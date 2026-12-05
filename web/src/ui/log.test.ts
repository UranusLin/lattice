import { describe, expect, it } from "vitest";
import type { EnvelopeEntry } from "../agent/hcs-read";
import { recordHash, signRecord, type AgentRecord } from "../lib/records";
import { ACTION_LABEL, buildRows, checkEntries, logStats } from "./log";
import {
  AGENT,
  holdDecision,
  outcome,
  rebalanceDecision,
  signLog,
  testKey,
  toEntries,
} from "./test-fixtures";

const key = testKey();
const other = testKey(9);
const TX = `0x${"ab".repeat(32)}` as const;

/** decision(hold) -> outcome(held) -> decision(rebalance) -> outcome(executed) */
function fourRecords() {
  const a = signLog([holdDecision(100)], key.secretKey);
  const b = signLog(
    [outcome(101, a.hashes[0], "held", { reason: "model chose hold" })],
    key.secretKey,
    1,
    a.hashes[0],
  );
  const c = signLog([rebalanceDecision(200)], key.secretKey, 2, b.hashes[0]);
  const d = signLog(
    [outcome(201, c.hashes[0], "executed", { tx: TX })],
    key.secretKey,
    3,
    c.hashes[0],
  );
  return [...a.envelopes, ...b.envelopes, ...c.envelopes, ...d.envelopes];
}

describe("checkEntries", () => {
  it("verifies signatures and the chain", () => {
    const checked = checkEntries(toEntries(fourRecords()), key.publicKey);
    expect(checked.map((c) => c.sig)).toEqual(["verified", "verified", "verified", "verified"]);
    expect(checked.map((c) => c.link)).toEqual(["intact", "intact", "intact", "intact"]);
    expect(logStats(checked)).toEqual({
      records: 4,
      signaturesValid: 4,
      unreadable: 0,
      chainBroken: 0,
      windowStart: false,
    });
  });

  it("without a key, nothing is verified", () => {
    const checked = checkEntries(toEntries(fourRecords()), null);
    expect(checked.every((c) => c.sig === "unverified")).toBe(true);
  });

  it("a different key fails every signature", () => {
    const checked = checkEntries(toEntries(fourRecords()), other.publicKey);
    expect(checked.every((c) => c.sig === "failed")).toBe(true);
  });

  it("a tampered record fails its signature and breaks the next link", () => {
    const envs = fourRecords();
    const tampered = { ...envs[2], r: { ...envs[2].r, ts: 999 } as AgentRecord };
    const checked = checkEntries(toEntries([envs[0], envs[1], tampered, envs[3]]), key.publicKey);
    expect(checked[2].sig).toBe("failed");
    expect(checked[3].link).toBe("broken");
  });

  it("a missing record is a seq gap", () => {
    const envs = fourRecords();
    const checked = checkEntries(toEntries([envs[0], envs[1], envs[3]]), key.publicKey);
    expect(checked[2].link).toBe("broken");
    expect(checked[2].linkNote).toMatch(/missing/);
  });

  it("a tail window marks its first record and chains the rest", () => {
    const envs = fourRecords();
    const checked = checkEntries(toEntries(envs.slice(2)), key.publicKey);
    expect(checked.map((c) => c.link)).toEqual(["window-start", "intact"]);
    expect(checked.map((c) => c.sig)).toEqual(["verified", "verified"]);
    expect(logStats(checked).windowStart).toBe(true);
  });

  it("on the whole log, a missing genesis is a broken chain", () => {
    const envs = fourRecords();
    const checked = checkEntries(toEntries(envs.slice(2)), key.publicKey, { requireGenesis: true });
    expect(checked.map((c) => c.link)).toEqual(["broken", "intact"]);
    expect(checked[0].linkNote).toMatch(/starts at seq 2, not 0/);
    expect(logStats(checked)).toMatchObject({ chainBroken: 1, windowStart: false });
  });

  it("an anchor makes the first record checkable", () => {
    const envs = fourRecords();
    const anchor = { seq: 1, hash: recordHash(envs[1].r) };
    const checked = checkEntries(toEntries(envs.slice(2)), key.publicKey, { anchor });
    expect(checked.map((c) => c.link)).toEqual(["intact", "intact"]);
  });

  it("an undecodable message is kept and breaks the next link", () => {
    const envs = fourRecords();
    const entries: EnvelopeEntry[] = toEntries(envs);
    entries.splice(2, 1, {
      sequenceNumber: 13,
      lastSequenceNumber: 18,
      consensusTimestamp: "1.0",
      error: "not valid JSON",
    });
    const checked = checkEntries(entries, key.publicKey);
    expect(checked[2].envelope).toBeUndefined();
    expect(checked[3].link).toBe("broken");
    expect(checked[3].linkNote).toMatch(/could not be decoded/);
    expect(logStats(checked).unreadable).toBe(1);
  });
});

describe("buildRows", () => {
  it("pairs decisions with outcomes, newest first", () => {
    const rows = buildRows(checkEntries(toEntries(fourRecords()), key.publicKey));
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      action: "rebalance",
      tx: TX,
      outcomeStatus: "executed",
      sell: { asset: "HBAR", base: "100000000" },
      expectedOut: { asset: "USDC", base: "1964079" },
      sig: "verified",
      link: "intact",
      rationale: "HBAR share above band.",
    });
    expect(rows[1]).toMatchObject({
      action: "hold",
      outcomeStatus: "held",
      rationale: "Within band.",
    });
  });

  it("maps propose to proposal and failures to failed with the intent kept", () => {
    const a = signLog([rebalanceDecision(10, "propose")], key.secretKey);
    const b = signLog(
      [outcome(11, a.hashes[0], "proposed", { tx: TX })],
      key.secretKey,
      1,
      a.hashes[0],
    );
    const c = signLog([rebalanceDecision(20)], key.secretKey, 2, b.hashes[0]);
    const d = signLog(
      [outcome(21, c.hashes[0], "failed", { reason: "Cooldown" })],
      key.secretKey,
      3,
      c.hashes[0],
    );
    const rows = buildRows(
      checkEntries(
        toEntries([...a.envelopes, ...b.envelopes, ...c.envelopes, ...d.envelopes]),
        key.publicKey,
      ),
    );
    expect(rows[0]).toMatchObject({ action: "failed", intended: "rebalance", reason: "Cooldown" });
    expect(rows[1]).toMatchObject({ action: "proposal", outcomeStatus: "proposed" });
  });

  it("a deferred outcome is its own neutral state", () => {
    const a = signLog([rebalanceDecision(10)], key.secretKey);
    const b = signLog(
      [outcome(11, a.hashes[0], "deferred", { reason: "cooldown until 12" })],
      key.secretKey,
      1,
      a.hashes[0],
    );
    const rows = buildRows(
      checkEntries(toEntries([...a.envelopes, ...b.envelopes]), key.publicKey),
    );
    expect(rows[0]).toMatchObject({
      action: "deferred",
      intended: "rebalance",
      reason: "cooldown until 12",
      sig: "verified",
    });
    expect(ACTION_LABEL.deferred).toBe("Deferred (cooldown)");
  });

  it("a decision with no outcome is pending; a read failure outcome stands alone", () => {
    const a = signLog(
      [{ kind: "outcome", ts: 5, status: "failed", reason: "read failed: timeout" }],
      key.secretKey,
    );
    const b = signLog([holdDecision(6)], key.secretKey, 1, a.hashes[0]);
    const rows = buildRows(
      checkEntries(toEntries([...a.envelopes, ...b.envelopes]), key.publicKey),
    );
    expect(rows.map((r) => r.action)).toEqual(["pending", "failed"]);
    expect(rows[0].intended).toBe("hold");
    expect(rows[1].reason).toBe("read failed: timeout");
  });

  it("invalid and error decisions keep their reason", () => {
    const a = signLog(
      [
        {
          kind: "decision",
          ts: 1,
          decision: { action: "invalid", reason: "schema: amountIn", raw: "{}" },
        },
      ],
      key.secretKey,
    );
    const b = signLog(
      [outcome(2, a.hashes[0], "invalid", { reason: "schema: amountIn" })],
      key.secretKey,
      1,
      a.hashes[0],
    );
    const c = signLog(
      [{ kind: "decision", ts: 3, decision: { action: "error", reason: "model error: 529" } }],
      key.secretKey,
      2,
      b.hashes[0],
    );
    const rows = buildRows(
      checkEntries(toEntries([...a.envelopes, ...b.envelopes, ...c.envelopes]), key.publicKey),
    );
    expect(rows[0]).toMatchObject({ action: "failed", reason: "model error: 529" });
    expect(rows[1]).toMatchObject({ action: "invalid", reason: "schema: amountIn" });
  });

  it("a row with one bad signature is failed", () => {
    const envs = fourRecords();
    const forged = signRecord(envs[3].r, "ML-DSA-65", other.secretKey);
    const rows = buildRows(
      checkEntries(toEntries([envs[0], envs[1], envs[2], forged]), key.publicKey),
    );
    expect(rows[0].sig).toBe("failed");
    expect(rows[1].sig).toBe("verified");
    expect(envs[0].r.agent).toBe(AGENT);
  });
});
