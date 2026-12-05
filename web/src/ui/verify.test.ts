import { describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  allPassed,
  matchOutcome,
  parseCaip10,
  runVerify,
  summaryLine,
  type TxEvent,
  type TxEvidence,
  type VerifyDeps,
  type VerifyProfile,
  type VerifyState,
} from "./verify";
import {
  AGENT,
  HBAR_ZERO,
  holdDecision,
  outcome,
  rebalanceDecision,
  signLog,
  testKey,
  toEntries,
  USDC,
} from "./test-fixtures";

const key = testKey();
const AGENT_ADDR = "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac" as Address;
const VAULT = "0x5a3bf423b20353ab195f6601500f70ee63fc4f91" as Address;
const FOREIGN = "0x00000000000000000000000000000000000bad00" as Address;
const TX1 = `0x${"11".repeat(32)}` as const;
const TX2 = `0x${"22".repeat(32)}` as const;

function profile(over: Partial<VerifyProfile> = {}): VerifyProfile {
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
    vault: { chainId: 296n, address: VAULT },
    ...over,
  } as VerifyProfile;
}

/**
 * hold pair; an executed rebalance (newer format, tx TX1); a failed rebalance whose tx TX2 reverted.
 */
function log(opts: { newer?: boolean } = { newer: true }) {
  const a = signLog([holdDecision(1)], key.secretKey);
  const b = signLog([outcome(2, a.hashes[0], "held")], key.secretKey, 1, a.hashes[0]);
  const c = signLog(
    [rebalanceDecision(3, "rebalance", opts.newer ? { vault: VAULT } : undefined)],
    key.secretKey,
    2,
    b.hashes[0],
  );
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

const executed = (recordHash: `0x${string}`, over: Partial<TxEvent> = {}): TxEvent => ({
  name: "Executed",
  address: VAULT,
  recordHash,
  trade: { tokenIn: HBAR_ZERO as Address, tokenOut: USDC as Address, amountIn: "100000000" },
  args: {},
  ...over,
});

function deps(
  over: Partial<VerifyDeps> & {
    event?: (hash: `0x${string}`) => TxEvent;
    from?: Address;
    to?: Address;
    newer?: boolean;
  } = {},
): VerifyDeps {
  const l = log({ newer: over.newer ?? true });
  return {
    resolve: async () => profile(),
    topicExists: async () => true,
    readLog: async (topic) => {
      expect(topic).toBe("0.0.42");
      return toEntries(l.envelopes);
    },
    txEvidence: async (tx): Promise<TxEvidence> =>
      tx === TX1
        ? {
            found: true,
            status: "success",
            from: over.from ?? AGENT_ADDR,
            to: over.to ?? VAULT,
            events: [(over.event ?? executed)(l.rebalanceHash)],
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

const status = (s: VerifyState) => s.steps.map((x) => x.status);

describe("runVerify", () => {
  it("happy path: every step ok, every comparison listed", async () => {
    const { final, seen } = await run(deps());
    expect(status(final)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
    expect(allPassed(final)).toBe(true);
    expect(final.summary).toMatchObject({
      records: 6,
      signaturesValid: 6,
      chainIntact: true,
      actions: 2,
      matched: 1,
      mismatched: 0,
    });
    expect(summaryLine(final.summary!, true)).toBe(
      "6 records, 6 signatures valid, chain intact, 1 of 2 actions matched on-chain",
    );
    const m = Object.values(final.matches).find((x) => x.state === "matched")!;
    expect(m.checks.map((c) => `${c.label}:${c.result}`)).toEqual([
      "sender is the agent:ok",
      "sent to the vault:ok",
      "decision names the vault:ok",
      "event carries the decision hash:ok",
      "event emitted by the vault:ok",
      "event kind:ok",
      "tokenIn:ok",
      "tokenOut:ok",
      "amountIn:ok",
    ]);
    expect(seen.some((s) => s.steps[0].status === "running")).toBe(true);
  });

  // Reviewer PoC 1: a valid key and an agent-log pointing at a topic that does not exist.
  it("a non-existent topic is a failure, never all green", async () => {
    const { final } = await run(deps({ topicExists: async () => false, readLog: async () => [] }));
    expect(final.steps[2]).toMatchObject({ status: "failed" });
    expect(final.steps[2].detail).toMatch(/does not exist/);
    expect(allPassed(final)).toBe(false);
  });

  it("an existing but empty topic fails step 4", async () => {
    const { final } = await run(deps({ readLog: async () => [] }));
    expect(final.steps[3]).toMatchObject({
      status: "failed",
      detail: "no signed records on this topic",
    });
    expect(final.steps[4].status).toBe("skipped");
    expect(allPassed(final)).toBe(false);
  });

  // Reviewer PoC 2: another contract emits Executed with the right record hash.
  it("a foreign contract emitting Executed(recordHash) does not match", async () => {
    const { final } = await run(deps({ event: (h) => executed(h, { address: FOREIGN }) }));
    const m =
      final.matches[
        Object.keys(final.matches)
          .map(Number)
          .sort((a, b) => a - b)[0]
      ];
    expect(m.state).toBe("mismatch");
    expect(m.note).toMatch(/emitted by .*not the vault/);
    expect(final.steps[4].status).toBe("failed");
    expect(allPassed(final)).toBe(false);
  });

  it("a transaction to another contract does not match", async () => {
    const { final } = await run(deps({ to: FOREIGN }));
    expect(Object.values(final.matches).some((m) => m.note.startsWith("sent to the vault"))).toBe(
      true,
    );
    expect(final.steps[4].status).toBe("failed");
  });

  it("a different amount in the event does not match", async () => {
    const { final } = await run(
      deps({
        event: (h) =>
          executed(h, {
            trade: { tokenIn: HBAR_ZERO as Address, tokenOut: USDC as Address, amountIn: "1" },
          }),
      }),
    );
    expect(Object.values(final.matches).find((m) => m.event)?.state).toBe("mismatch");
    expect(final.steps[4].status).toBe("failed");
  });

  it("an unknown sender (no Hedera address on the name) fails", async () => {
    const { final } = await run(deps({ resolve: async () => profile({ addrHedera: null }) }));
    expect(final.steps[4].status).toBe("failed");
    expect(Object.values(final.matches)[0].checks[0]).toMatchObject({ result: "failed" });
  });

  it("older records without trade fields are not comparable: partial, not green", async () => {
    const { final } = await run(deps({ newer: false }));
    expect(final.steps[4].status).toBe("partial");
    expect(final.summary!.notComparable).toBe(1);
    expect(allPassed(final)).toBe(false);
  });

  it("an executed outcome without a transaction fails", async () => {
    const a = signLog([rebalanceDecision(1, "rebalance", { vault: VAULT })], key.secretKey);
    const b = signLog([outcome(2, a.hashes[0], "executed")], key.secretKey, 1, a.hashes[0]);
    const { final } = await run(
      deps({ readLog: async () => toEntries([...a.envelopes, ...b.envelopes]) }),
    );
    expect(Object.values(final.matches)[0].state).toBe("missing-tx");
    expect(final.steps[4].status).toBe("failed");
  });

  it("no agent-vault record fails step 5 with a clear message", async () => {
    const { final } = await run(deps({ resolve: async () => profile({ vault: null }) }));
    expect(final.steps[4]).toMatchObject({ status: "failed" });
    expect(final.steps[4].detail).toMatch(/no agent-vault record/);
  });

  it("no actions at all: step 5 skipped, not green", async () => {
    const a = signLog([holdDecision(1)], key.secretKey);
    const b = signLog([outcome(2, a.hashes[0], "held")], key.secretKey, 1, a.hashes[0]);
    const { final } = await run(
      deps({ readLog: async () => toEntries([...a.envelopes, ...b.envelopes]) }),
    );
    expect(final.steps[4]).toMatchObject({ status: "skipped" });
    expect(final.steps[4].detail).toMatch(/no actions to match/);
    expect(allPassed(final)).toBe(false);
  });

  it("a log missing its genesis record is a broken chain", async () => {
    const l = log();
    const { final } = await run(deps({ readLog: async () => toEntries(l.envelopes.slice(2)) }));
    expect(final.summary!.chainIntact).toBe(false);
    expect(final.steps[3].status).toBe("failed");
  });

  it("a name that does not resolve stops cleanly", async () => {
    const { final } = await run(
      deps({ resolve: async () => profile({ resolver: null, pqKey: null }) }),
    );
    expect(final.outcome).toBe("no-resolve");
    expect(final.steps[0].detail).toMatch(/does not resolve/);
    expect(final.steps.slice(1).every((s) => s.status === "skipped")).toBe(true);
  });

  it("no pq-key: the log is still shown, signatures are skipped", async () => {
    const { final } = await run(deps({ resolve: async () => profile({ pqKey: null }) }));
    expect(final.outcome).toBe("no-key");
    expect(final.steps[1].detail).toMatch(/no pq-key record/);
    expect(final.steps[3].status).toBe("skipped");
    expect(final.checked!.every((c) => c.sig === "unverified")).toBe(true);
    expect(allPassed(final)).toBe(false);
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
  const ctx = { vault: VAULT, agent: AGENT_ADDR };
  const o = {
    hcsSeq: 7,
    tx: TX1,
    ref: `0x${"ab".repeat(32)}` as `0x${string}`,
    status: "executed",
  };
  it("not found", () => {
    expect(matchOutcome(o, { found: false }, ctx).state).toBe("not-found");
  });
  it("a revert is a mismatch unless the outcome says failed", () => {
    const reverted: TxEvidence = {
      found: true,
      status: "reverted",
      from: AGENT_ADDR,
      to: VAULT,
      events: [],
    };
    expect(matchOutcome(o, reverted, ctx).state).toBe("mismatch");
    expect(matchOutcome({ ...o, status: "failed" }, reverted, ctx).state).toBe("reverted");
  });
  it("success without vault events", () => {
    const m = matchOutcome(
      o,
      { found: true, status: "success", from: AGENT_ADDR, to: VAULT, events: [] },
      ctx,
    );
    expect(m.state).toBe("mismatch");
    expect(m.note).toMatch(/no Executed or Proposed event/);
  });
  it("a sender other than the agent fails", () => {
    const m = matchOutcome(
      o,
      { found: true, status: "success", from: VAULT, to: VAULT, events: [executed(o.ref)] },
      ctx,
    );
    expect(m.state).toBe("mismatch");
    expect(m.note).toMatch(/sender is the agent/);
  });
  it("the wrong event kind for the status fails", () => {
    const m = matchOutcome(
      { ...o, status: "proposed" },
      { found: true, status: "success", from: AGENT_ADDR, to: VAULT, events: [executed(o.ref)] },
      ctx,
    );
    expect(m.state).toBe("mismatch");
  });
});

describe("parseCaip10", () => {
  it("parses eip155 accounts only", () => {
    expect(parseCaip10(`eip155:296:${VAULT}`)).toEqual({ chainId: 296n, address: VAULT });
    expect(parseCaip10("hedera:testnet:0.0.1")).toBeNull();
    expect(parseCaip10(42)).toBeNull();
  });
});
