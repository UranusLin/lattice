import { zeroAddress, type Hex } from "viem";
import { beforeEach, describe, expect, it } from "vitest";
import { generateKey } from "../lib/pq";
import {
  decodeEnvelope,
  encodeEnvelope,
  recordHash,
  signRecord,
  verifyChain,
  ZERO_HASH,
  type Envelope,
} from "../lib/records";
import type { ActResult } from "./act";
import type { MarketSummary, Trade, VaultState } from "./feeds";
import type { EnvelopeEntry } from "./hcs-read";
import {
  _resetTickLock,
  assertOutcome,
  runTick,
  tradeJson,
  type TickDeps,
  type TickMemory,
} from "./tick";

const USDC = "0x0000000000000000000000000000000000001549" as const;
const ONE = 100_000_000n;
const NOW = 1_800_000_000;
const TX = `0x${"ab".repeat(32)}` as Hex;
const keys = generateKey("ML-DSA-65", new Uint8Array(32).fill(1));

const market: MarketSummary = {
  feed: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
  decimals: 8,
  price: "0.0446",
  answer: 4_460_000n,
  roundId: (1n << 64n) | 5n,
  updatedAt: NOW - 60,
  ageSec: 60,
  stale: false,
  rounds: [],
  volatility: 0.004,
  trend: 0.01,
};

const vault: VaultState = {
  address: "0x00000000000000000000000000000000000000aa",
  owner: "0x00000000000000000000000000000000000000cc",
  ownerPqKey: "0x00000000000000000000000000000000000000dd",
  pqNonce: 3n,
  hbar: 900n * ONE,
  usdc: 200_000_000n,
  usdcToken: USDC,
  // fee 1500 differs from deps.fee (3000) so tests prove the vault's pinned fee is used
  usdcConfig: {
    token: USDC,
    allowed: true,
    fee: 1500,
    maxInPerTrade: 150_000_000n,
    dailyInLimit: 400_000_000n,
    usedToday: 0n,
  },
  policy: { maxPerTrade: 100n * ONE, dailyLimit: 300n * ONE, maxSlippageBps: 100, cooldown: 600 },
  usedToday: 0n,
  lastRebalanceAt: 0,
  agent: "0x00000000000000000000000000000000000000bb",
  agentExpiry: NOW + 86_400,
  paused: false,
  proposalCount: 0n,
  pending: [],
};

type World = {
  topic: Envelope[];
  calls: {
    rebalance: Array<[Trade, Hex]>;
    propose: Array<[Trade, Hex]>;
    decide: unknown[];
    quoteFees?: number[];
  };
  failSubmit?: (n: number) => boolean;
  actResult?: ActResult;
};

function makeDeps(world: World, decision: unknown, over: Partial<TickDeps> = {}): TickDeps {
  let submits = 0;
  const memory: TickMemory = {};
  return {
    agentName: "trader.lattice.eth",
    usdc: USDC,
    fee: 3000,
    nowSec: () => NOW,
    feeds: {
      readMarket: async () => market,
      readVault: async () => vault,
      // 2 USDC per HBAR at the pool, 0.5 HBAR per USDC
      quote: async ({ tokenIn, amountIn, fee }) => {
        (world.calls.quoteFees ??= []).push(fee);
        return tokenIn === zeroAddress ? amountIn / 50n : amountIn * 50n;
      },
    },
    model: {
      decide: async (input) => {
        world.calls.decide.push(input);
        if (decision instanceof Error) throw decision;
        return decision;
      },
    },
    hcs: {
      readLatest: async (n) =>
        world.topic.slice(-n).map((envelope, i): EnvelopeEntry => ({
          sequenceNumber: i,
          lastSequenceNumber: i,
          consensusTimestamp: `${envelope.r.ts}.0`,
          envelope,
        })),
      submit: async (env) => {
        submits++;
        if (world.failSubmit?.(submits)) throw new Error("INVALID_SIGNATURE");
        // Round-trip through the wire format, as HCS would.
        world.topic.push(decodeEnvelope(encodeEnvelope(env)));
        return { sequenceNumber: world.topic.length, transactionId: "0.0.1@1.1" };
      },
    },
    act: {
      rebalance: async (t, h) => {
        world.calls.rebalance.push([t, h]);
        return world.actResult ?? { hash: TX, status: "success" };
      },
      propose: async (t, h) => {
        world.calls.propose.push([t, h]);
        return world.actResult ?? { hash: TX, status: "success", proposalId: 7n };
      },
    },
    sign: (r) => signRecord(r, "ML-DSA-65", keys.secretKey),
    memory,
    ...over,
  };
}

function newWorld(): World {
  return { topic: [], calls: { rebalance: [], propose: [], decide: [] } };
}

const sellHbar = (amount: bigint) => ({
  action: "rebalance",
  sell: "HBAR",
  buy: "USDC",
  amountIn: amount.toString(),
  rationale: "HBAR share 69% vs band 30-70%",
  confidence: 0.8,
});

beforeEach(() => _resetTickLock());

describe("runTick", () => {
  it("rebalance: records the decision first, passes its hash to the vault, then records the outcome", async () => {
    const w = newWorld();
    const res = await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(res.status).toBe("done");
    if (res.status !== "done") return;
    expect(w.calls.rebalance).toHaveLength(1);
    const [trade, hash] = w.calls.rebalance[0];
    expect(hash).toBe(recordHash(w.topic[0].r));
    expect(trade).toMatchObject({
      tokenIn: zeroAddress,
      tokenOut: USDC,
      amountIn: 50n * ONE,
      minOut: (((50n * ONE) / 50n) * 9900n) / 10000n,
    });
    expect(w.topic.map((e) => e.r.kind)).toEqual(["decision", "outcome"]);
    expect(w.topic[0].r.decision).toMatchObject({
      action: "rebalance",
      mode: "rebalance",
      confidence: "0.80",
    });
    expect(w.topic[1].r).toMatchObject({
      status: "executed",
      tx: TX,
      ref: hash,
      prev: hash,
      seq: 1,
    });
    expect(res.outcome.status).toBe("executed");
    // The model saw the holdings valued at the pool price and the remaining allowance.
    expect(w.calls.decide[0]).toMatchObject({
      holdings: { poolUsdcPerHbar: "2000000" },
      policy: { remainingToday: (300n * ONE).toString() },
    });
  });

  it("first record uses seq 0 and the zero prev; the chain verifies", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(w.topic[0].r.seq).toBe(0);
    expect(w.topic[0].r.prev).toBe(ZERO_HASH);
    const check = verifyChain(w.topic, keys.publicKey);
    expect(check.every((c) => c.sigOk && c.prevOk && c.seqOk)).toBe(true);
  });

  it("seq/prev continue from the latest record on the topic across ticks", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, sellHbar(50n * ONE)));
    await runTick(makeDeps(w, { ...sellHbar(0n), action: "hold" }, { nowSec: () => NOW + 700 }));
    expect(w.topic.map((e) => e.r.seq)).toEqual([0, 1, 2, 3]);
    expect(verifyChain(w.topic, keys.publicKey).every((c) => c.sigOk && c.prevOk && c.seqOk)).toBe(
      true,
    );
  });

  it("propose: above maxPerTrade goes to the owner", async () => {
    const w = newWorld();
    const res = await runTick(makeDeps(w, sellHbar(150n * ONE)));
    expect(w.calls.rebalance).toHaveLength(0);
    expect(w.calls.propose).toHaveLength(1);
    expect(w.topic[1].r).toMatchObject({ status: "proposed", reason: "above maxPerTrade" });
    expect(res.status === "done" && res.outcome.proposalId).toBe("7");
  });

  it("hold: decision and outcome recorded, nothing sent", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, { ...sellHbar(0n), action: "hold" }));
    expect(w.calls.rebalance.length + w.calls.propose.length).toBe(0);
    expect(w.topic.map((e) => e.r.kind)).toEqual(["decision", "outcome"]);
    expect(w.topic[1].r).toMatchObject({ status: "held", reason: "model chose hold" });
  });

  it("invalid decision (over balance) is recorded as invalid, not fixed", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, sellHbar(901n * ONE)));
    expect(w.calls.rebalance.length + w.calls.propose.length).toBe(0);
    expect(w.topic[0].r.decision).toMatchObject({
      action: "invalid",
      reason: expect.stringContaining("exceeds HBAR balance"),
    });
    expect(w.topic[1].r).toMatchObject({ status: "invalid" });
  });

  it("model error (thrown or reported) is a failed tick, recorded, nothing sent", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, new Error("529 overloaded")));
    expect(w.topic[0].r.decision).toMatchObject({
      action: "error",
      reason: "model error: 529 overloaded",
    });
    expect(w.topic[1].r).toMatchObject({ status: "failed", reason: "model error: 529 overloaded" });
    const w2 = newWorld();
    await runTick(makeDeps(w2, { modelError: "model refused" }));
    expect(w2.topic[1].r).toMatchObject({ status: "failed", reason: "model error: model refused" });
    expect(w.calls.rebalance.length + w2.calls.rebalance.length).toBe(0);
  });

  it("read failure writes an outcome-only failed record and asks no model", async () => {
    const w = newWorld();
    const deps = makeDeps(w, sellHbar(50n * ONE));
    deps.feeds.readVault = async () => {
      throw new Error("hashio 429");
    };
    const res = await runTick(deps);
    expect(res.status).toBe("read_failed");
    expect(w.calls.decide).toHaveLength(0);
    expect(w.topic).toHaveLength(1);
    expect(w.topic[0].r).toMatchObject({
      kind: "outcome",
      seq: 0,
      status: "failed",
      reason: "read failed: hashio 429",
    });
    expect(w.topic[0].r.ref).toBeUndefined();
  });

  it("an agent with no expiry (uint64 max) still produces a canonical record", async () => {
    const w = newWorld();
    const deps = makeDeps(w, { ...sellHbar(0n), action: "hold" });
    deps.feeds.readVault = async () => ({ ...vault, agentExpiry: Number(2n ** 64n - 1n) });
    expect((await runTick(deps)).status).toBe("done");
    expect((w.topic[0].r.inputs as { policy: { agentExpiry: string } }).policy.agentExpiry).toBe(
      "18446744073709552000",
    );
  });

  it("HCS failure on the decision: no action, nothing else written", async () => {
    const w = newWorld();
    w.failSubmit = (n) => n === 1;
    const res = await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(res.status).toBe("hcs_failed");
    expect(w.calls.rebalance.length + w.calls.propose.length).toBe(0);
    expect(w.topic).toHaveLength(0);
  });

  it("vault revert: outcome failed with the decoded error name", async () => {
    const w = newWorld();
    w.actResult = { status: "failed", error: "OverDailyLimit" };
    const res = await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(w.topic[1].r).toMatchObject({ status: "failed", reason: "OverDailyLimit" });
    expect(w.topic[1].r.tx).toBeUndefined();
    expect(res.status === "done" && res.outcome.status).toBe("failed");
  });

  it("on-chain revert keeps the tx hash in the outcome", async () => {
    const w = newWorld();
    w.actResult = { hash: TX, status: "reverted", error: "reverted on-chain" };
    await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(w.topic[1].r).toMatchObject({ status: "failed", tx: TX, reason: "reverted on-chain" });
  });

  it("in-flight guard: refuses while the latest decision has no outcome and is < 5 min old", async () => {
    const w = newWorld();
    w.failSubmit = (n) => n === 2; // outcome fails to reach HCS
    await runTick(makeDeps(w, { ...sellHbar(0n), action: "hold" }));
    expect(w.topic.map((e) => e.r.kind)).toEqual(["decision"]);
    w.failSubmit = undefined;
    const busy = await runTick(makeDeps(w, sellHbar(50n * ONE), { nowSec: () => NOW + 299 }));
    expect(busy.status).toBe("in_flight");
    expect(w.calls.decide).toHaveLength(1); // the model is not even asked
    const later = await runTick(makeDeps(w, sellHbar(50n * ONE), { nowSec: () => NOW + 300 }));
    expect(later.status).toBe("done");
    expect(w.topic.map((e) => e.r.seq)).toEqual([0, 1, 2]); // continues from the orphan decision
  });

  it("never runs two ticks at once in one process", async () => {
    const w = newWorld();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = makeDeps(w, sellHbar(50n * ONE));
    const readMarket = slow.feeds.readMarket;
    slow.feeds.readMarket = async () => {
      await gate;
      return readMarket();
    };
    const first = runTick(slow);
    const second = await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(second.status).toBe("busy");
    release();
    expect((await first).status).toBe("done");
  });

  it("uses in-memory head when the mirror node lags behind", async () => {
    const w = newWorld();
    const deps = makeDeps(w, { ...sellHbar(0n), action: "hold" });
    await runTick(deps);
    const lagging = {
      ...deps,
      hcs: { ...deps.hcs, readLatest: async () => [] as EnvelopeEntry[] },
    };
    await runTick(lagging);
    expect(w.topic.map((e) => e.r.seq)).toEqual([0, 1, 2, 3]);
    expect(verifyChain(w.topic, keys.publicKey).every((c) => c.prevOk)).toBe(true);
  });
  it("records exactly the trade it sends, as strings, and ties the record to the vault", async () => {
    for (const amount of [50n * ONE, 150n * ONE]) {
      const w = newWorld();
      await runTick(makeDeps(w, sellHbar(amount)));
      const sent = [...w.calls.rebalance, ...w.calls.propose];
      expect(sent).toHaveLength(1);
      const recorded = (w.topic[0].r.decision as { trade: unknown }).trade;
      expect(recorded).toEqual(tradeJson(sent[0][0]));
      expect(Object.values(recorded as object).every((x) => typeof x === "string")).toBe(true);
      expect(sent[0][0].fee).toBe(1500);
      expect(w.calls.quoteFees?.every((f) => f === 1500)).toBe(true);
      expect((w.topic[0].r.inputs as { vault: string }).vault).toBe(
        "eip155:296:0x00000000000000000000000000000000000000aa",
      );
    }
  });

  it("every decision record carries inputs.vault, hold and invalid included", async () => {
    const w = newWorld();
    await runTick(makeDeps(w, sellHbar(901n * ONE)));
    expect((w.topic[0].r.inputs as { vault: string }).vault).toMatch(/^eip155:296:0x/);
  });

  it("cooldown: a within-limit trade is deferred, nothing is sent or proposed", async () => {
    const w = newWorld();
    const deps = makeDeps(w, sellHbar(50n * ONE));
    deps.feeds.readVault = async () => ({ ...vault, lastRebalanceAt: NOW - 100 });
    await runTick(deps);
    expect(w.calls.rebalance.length + w.calls.propose.length).toBe(0);
    expect(w.topic[0].r.decision).toMatchObject({
      mode: "hold",
      routeReason: `cooldown until ${NOW + 500}`,
    });
    expect(w.topic[1].r).toMatchObject({
      status: "deferred",
      reason: `cooldown until ${NOW + 500}`,
    });
  });

  it("USDC sale over the token per-trade cap is proposed and the model saw the cap", async () => {
    const w = newWorld();
    await runTick(
      makeDeps(w, { ...sellHbar(0n), sell: "USDC", buy: "HBAR", amountIn: "150000001" }),
    );
    expect(w.calls.propose).toHaveLength(1);
    expect(w.topic[1].r).toMatchObject({ status: "proposed", reason: "above USDC maxInPerTrade" });
    expect(w.calls.decide[0]).toMatchObject({
      policy: { usdcMaxInPerTrade: "150000000", usdcRemainingToday: "400000000", poolFee: 1500 },
    });
  });

  it("executed/proposed outcomes always carry tx: success without a hash is recorded as failed", async () => {
    const w = newWorld();
    w.actResult = { status: "success" };
    await runTick(makeDeps(w, sellHbar(50n * ONE)));
    expect(w.topic[1].r).toMatchObject({ status: "failed" });
    expect(w.topic[1].r.tx).toBeUndefined();
    const base = {
      v: 1 as const,
      kind: "outcome" as const,
      agent: "a",
      seq: 1,
      ts: 1,
      prev: ZERO_HASH,
    };
    expect(() => assertOutcome({ ...base, status: "executed" })).toThrow(/without tx/);
    expect(() => assertOutcome({ ...base, status: "proposed" })).toThrow(/without tx/);
    expect(() => assertOutcome({ ...base, status: "executed", tx: TX })).not.toThrow();
    expect(() => assertOutcome({ ...base, status: "held" })).not.toThrow();
  });

  it("errors in records never carry URLs", async () => {
    const w = newWorld();
    const deps = makeDeps(w, sellHbar(50n * ONE));
    deps.feeds.readVault = async () => {
      throw new Error("HTTP request failed.\n\nURL: https://rpc.example.com/?key=secret");
    };
    await runTick(deps);
    expect(w.topic[0].r.reason).toBe("read failed: HTTP request failed.");
  });
});
