import { zeroAddress } from "viem";
import { describe, expect, it } from "vitest";
import type { Decision } from "./decide";
import {
  minOutFor,
  PROPOSE_TTL_SEC,
  REBALANCE_TTL_SEC,
  routeDecision,
  type RouteInput,
} from "./route";

const USDC = "0x0000000000000000000000000000000000001549" as const;
const HBAR = 100_000_000n; // tinybars per HBAR
const NOW = 1_800_000_000;

const policy = {
  maxPerTrade: 100n * HBAR,
  dailyLimit: 300n * HBAR,
  maxSlippageBps: 100,
  cooldown: 600,
};
const vault = {
  policy,
  usedToday: 0n,
  lastRebalanceAt: 0,
  paused: false,
  agentExpiry: NOW + 86_400,
};

function input(d: Partial<Decision>, over: Partial<RouteInput> = {}): RouteInput {
  return {
    decision: {
      action: "rebalance",
      sell: "HBAR",
      buy: "USDC",
      amountIn: (50n * HBAR).toString(),
      rationale: "r",
      confidence: 0.5,
      ...d,
    },
    quoteOut: 100_000_000n, // 100 USDC
    vault,
    usdc: USDC,
    fee: 3000,
    nowSec: NOW,
    ...over,
  };
}

describe("minOutFor", () => {
  it("applies slippage in bigint and floors", () => {
    expect(minOutFor(10_000n, 100)).toBe(9_900n);
    expect(minOutFor(999n, 100)).toBe(989n); // 989.01 floors
    expect(minOutFor(1n, 100)).toBe(0n);
    expect(minOutFor(123n, 0)).toBe(123n);
    expect(() => minOutFor(1n, 10_001)).toThrow();
  });
});

describe("routeDecision", () => {
  it("HBAR → USDC within limits: rebalance, value = amountIn in tinybars", () => {
    const r = routeDecision(input({}));
    expect(r.mode).toBe("rebalance");
    if (r.mode !== "rebalance") return;
    expect(r.value).toBe(50n * HBAR);
    expect(r.trade).toEqual({
      tokenIn: zeroAddress,
      tokenOut: USDC,
      fee: 3000,
      amountIn: 50n * HBAR,
      minOut: 99_000_000n,
      deadline: BigInt(NOW + REBALANCE_TTL_SEC),
    });
  });

  it("USDC → HBAR: value is the expected HBAR out (tinybars), token is tokenIn", () => {
    const r = routeDecision(
      input({ sell: "USDC", buy: "HBAR", amountIn: "20000000" }, { quoteOut: 40n * HBAR }),
    );
    expect(r.mode).toBe("rebalance");
    if (r.mode !== "rebalance") return;
    expect(r.value).toBe(40n * HBAR);
    expect(r.trade.tokenIn).toBe(USDC);
    expect(r.trade.tokenOut).toBe(zeroAddress);
    expect(r.trade.amountIn).toBe(20_000_000n);
    expect(r.trade.minOut).toBe((40n * HBAR * 9_900n) / 10_000n);
  });

  it("exactly maxPerTrade rebalances, one tinybar above proposes", () => {
    expect(routeDecision(input({ amountIn: (100n * HBAR).toString() })).mode).toBe("rebalance");
    const r = routeDecision(input({ amountIn: (100n * HBAR + 1n).toString() }));
    expect(r.mode).toBe("propose");
    expect(r.reason).toBe("above maxPerTrade");
    if (r.mode === "propose") expect(r.trade.deadline).toBe(BigInt(NOW + PROPOSE_TTL_SEC));
  });

  it("USDC → HBAR boundary uses the expected out", () => {
    const d = { sell: "USDC" as const, buy: "HBAR" as const, amountIn: "1000000" };
    expect(routeDecision(input(d, { quoteOut: 100n * HBAR })).mode).toBe("rebalance");
    expect(routeDecision(input(d, { quoteOut: 100n * HBAR + 1n })).mode).toBe("propose");
  });

  it("daily remainder: exactly filling the day rebalances, beyond it proposes", () => {
    const used = { ...vault, usedToday: 250n * HBAR };
    expect(routeDecision(input({}, { vault: used })).mode).toBe("rebalance"); // 250 + 50 = 300
    const r = routeDecision(input({ amountIn: (50n * HBAR + 1n).toString() }, { vault: used }));
    expect(r).toMatchObject({ mode: "propose", reason: "above remaining daily allowance" });
  });

  it("cooldown: proposes until lastRebalanceAt + cooldown, rebalances at exactly that second", () => {
    const v = { ...vault, lastRebalanceAt: NOW - 599 };
    expect(routeDecision(input({}, { vault: v }))).toMatchObject({
      mode: "propose",
      reason: `cooldown until ${NOW + 1}`,
    });
    expect(routeDecision(input({}, { vault: { ...vault, lastRebalanceAt: NOW - 600 } })).mode).toBe(
      "rebalance",
    );
    // lastRebalanceAt == 0 means never rebalanced: no cooldown even if cooldown > now
    expect(
      routeDecision(input({}, { vault: { ...vault, policy: { ...policy, cooldown: 2 ** 31 } } }))
        .mode,
    ).toBe("rebalance");
  });

  it("hold decisions, paused vault and expired agent hold", () => {
    expect(routeDecision(input({ action: "hold" }))).toEqual({
      mode: "hold",
      reason: "model chose hold",
    });
    expect(routeDecision(input({}, { vault: { ...vault, paused: true } }))).toEqual({
      mode: "hold",
      reason: "vault is paused",
    });
    expect(routeDecision(input({}, { vault: { ...vault, agentExpiry: NOW } }))).toEqual({
      mode: "hold",
      reason: "agent key expired",
    });
  });

  it("a quote whose minOut floors to zero is invalid (the vault would revert ZeroMinOut)", () => {
    expect(routeDecision(input({}, { quoteOut: 1n }))).toMatchObject({
      mode: "hold",
      invalid: true,
    });
  });
});
