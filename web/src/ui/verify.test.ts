import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import type { AgentProfile } from "../lib/ens/read";
import {
  allStepsOk,
  matchOutcome,
  runVerify,
  summaryLine,
  type TxEvidence,
  type VerifyDeps,
  type VerifyState,
} from "./verify";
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
const AGENT_ADDR = "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac" as Address;
const VAULT = "0x5a3bf423b20353ab195f6601500f70ee63fc4f91" as Address;
const TX1 = `0x${"11".repeat(32)}` as const;
const TX2 = `0x${"22".repeat(32)}` as const;

function profile(over: Partial<AgentProfile> = {}): AgentProfile {
  return {
    name: AGENT,
    resolver: "0x00000000000000000000000000000000000000aa",
    addr60: AGENT_ADDR,
    addrHedera: AGENT_ADDR,
    texts: {
      "agent-context": "ctx",
      "agent-endpoint[web]": "https://x",
      "agent-endpoint[mcp]": null,
      "agent-log": "hedera:testnet:0.0.42",
    },
    registrations: [],
    accounts296: [],
    accountProofs: [],
    paymentPreference: null,
    errors: [],
    pqKey: { alg: "ML-DSA-65", publicKey: key.publicKey },
    ...over,
  };
}

/** hold pair, then a rebalance pair with tx TX1, then a failed rebalance with reverted TX2. */
function log() {
  const a = signLog([holdDecision(1)], key.secretKey);
  const b = signLog([outcome(2, a.hashes[0], "held")], key.secretKey, 1, a.hashes[0]);
  const c = signLog([rebalanceDecision(3)], key.secretKey, 2, b.hashes[0]);
  const d = signLog(
    [outcome(4, c.hashes[0], "executed", { tx: TX1 })],
    key.secretKey,
    3,
    c.hashes[0],
  );
  const e = signLog([rebalanceDecision(5)], key.secretKey, 4, d.hashes[0]);
  const f = signLog(
    [outcome(6, e.hashes[0], "failed", { tx: TX2, reason: "reverted" })],
    key.secretKey,
    5,
    e.hashes[0],
  );
  return { envelopes: [a, b, c, d, e, f].flatMap((x) => x.envelopes), rebalanceHash: c.hashes[0] };
}

function deps(over: Partial<VerifyDeps> & { hash?: `0x${string}` } = {}): VerifyDeps {
  const l = log();
  const hash = over.hash ?? l.rebalanceHash;
  return {
    resolve: async () => profile(),
    readLog: async (topic) => {
      expect(topic).toBe("0.0.42");
      return toEntries(l.envelopes);
    },
    txEvidence: async (tx): Promise<TxEvidence> =>
      tx === TX1
        ? {
            found: true,
            status: "success",
            from: AGENT_ADDR,
            to: VAULT,
            events: [{ name: "Executed", address: VAULT, recordHash: hash, args: {} }],
          }
        : { found: true, status: "reverted", from: AGENT_ADDR, to: VAULT, events: [] },
    ...over,
  };
}

async function run(d: VerifyDeps, name = AGENT) {
  const seen: VerifyState[] = [];
  const final = await runVerify(name, d, (s) => seen.push(s));
  return { final, seen };
}

describe("runVerify", () => {
  it("happy path: every step ok, summary counts", async () => {
    const { final, seen } = await run(deps());
    expect(final.steps.map((s) => s.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(allStepsOk(final)).toBe(true);
    expect(final.outcome).toBe("complete");
    expect(final.summary).toMatchObject({
      records: 6,
      signaturesValid: 6,
      chainIntact: true,
      actions: 2,
      matched: 1,
      mismatched: 0,
      otherAgent: 0,
    });
    expect(summaryLine(final.summary!, true)).toBe(
      "6 records, 6 signatures valid, chain intact, 1 of 2 actions matched on-chain",
    );
    expect(
      Object.values(final.matches)
        .map((m) => m.state)
        .sort(),
    ).toEqual(["matched", "reverted"]);
    expect(seen.some((s) => s.steps[0].status === "running")).toBe(true);
    expect(final.rows).toHaveLength(3);
  });

  it("an event with another record hash is a mismatch and fails the step", async () => {
    const { final } = await run(deps({ hash: `0x${"99".repeat(32)}` }));
    expect(final.steps[4].status).toBe("failed");
    expect(final.summary!.mismatched).toBe(1);
    expect(allStepsOk(final)).toBe(false);
  });

  it("a name that does not resolve stops cleanly", async () => {
    const { final } = await run(
      deps({ resolve: async () => profile({ resolver: null, pqKey: null }) }),
    );
    expect(final.outcome).toBe("no-resolve");
    expect(final.steps[0]).toMatchObject({ status: "failed" });
    expect(final.steps[0].detail).toMatch(/does not resolve/);
    expect(final.steps.slice(1).every((s) => s.status === "skipped")).toBe(true);
  });

  it("no pq-key: the log is still shown, signatures are skipped", async () => {
    const { final } = await run(deps({ resolve: async () => profile({ pqKey: null }) }));
    expect(final.outcome).toBe("no-key");
    expect(final.steps[1]).toMatchObject({ status: "failed" });
    expect(final.steps[1].detail).toMatch(/no pq-key record/);
    expect(final.steps[3].status).toBe("skipped");
    expect(final.checked!.every((c) => c.sig === "unverified")).toBe(true);
  });

  it("no agent-log record", async () => {
    const p = profile();
    const { final } = await run(
      deps({ resolve: async () => ({ ...p, texts: { ...p.texts, "agent-log": null } }) }),
    );
    expect(final.outcome).toBe("no-log");
    expect(final.steps[2].detail).toMatch(/no agent-log/);
  });

  it("a key that is not the signer fails the signature step", async () => {
    const { final } = await run(
      deps({
        resolve: async () =>
          profile({ pqKey: { alg: "ML-DSA-65", publicKey: testKey(3).publicKey } }),
      }),
    );
    expect(final.steps[3].status).toBe("failed");
    expect(final.summary!.signaturesValid).toBe(0);
  });

  it("resolver errors and mirror errors end with a reason", async () => {
    const a = await run(deps({ resolve: async () => Promise.reject(new Error("invalid name")) }));
    expect(a.final.outcome).toBe("error");
    expect(a.final.steps[0].detail).toMatch(/invalid name/);
    const b = await run(deps({ readLog: async () => Promise.reject(new Error("HTTP 503")) }));
    expect(b.final.steps[2].detail).toMatch(/HTTP 503/);
  });

  it("counts records that name another agent", async () => {
    const { final } = await run(deps(), "someone-else.eth");
    expect(final.summary!.otherAgent).toBe(6);
    expect(final.steps[3].status).toBe("failed");
  });
});

describe("matchOutcome", () => {
  const o = {
    hcsSeq: 7,
    tx: TX1,
    ref: `0x${"ab".repeat(32)}` as `0x${string}`,
    status: "executed",
  };
  it("not found", () => {
    expect(matchOutcome(o, { found: false }, AGENT_ADDR).state).toBe("not-found");
  });
  it("a revert is a mismatch unless the outcome says failed", () => {
    const reverted: TxEvidence = {
      found: true,
      status: "reverted",
      from: AGENT_ADDR,
      to: VAULT,
      events: [],
    };
    expect(matchOutcome(o, reverted, AGENT_ADDR).state).toBe("mismatch");
    expect(matchOutcome({ ...o, status: "failed" }, reverted, AGENT_ADDR).state).toBe("reverted");
  });
  it("success without vault events", () => {
    expect(
      matchOutcome(
        o,
        { found: true, status: "success", from: AGENT_ADDR, to: VAULT, events: [] },
        AGENT_ADDR,
      ).state,
    ).toBe("no-event");
  });
  it("flags a sender other than the agent", () => {
    const m = matchOutcome(
      o,
      {
        found: true,
        status: "success",
        from: VAULT,
        to: VAULT,
        events: [{ name: "Proposed", address: VAULT, recordHash: o.ref, args: {} }],
      },
      AGENT_ADDR,
    );
    expect(m).toMatchObject({ state: "matched", senderMatches: false });
  });
});
