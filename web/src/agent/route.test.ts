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
const usdcConfig = {
  token: USDC,
  allowed: true,
  fee: 3000,
  maxInPerTrade: 150_000_000n, // 150 USDC
  dailyInLimit: 400_000_000n, // 400 USDC
  usedToday: 0n,
};
const vault = {
  policy,
  usedToday: 0n,
  lastRebalanceAt: 0,
  paused: false,
  agentExpiry: NOW + 86_400,
  usdcConfig,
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

  it("cooldown: a within-limit trade is deferred (never proposed), rebalances at exactly readyAt", () => {
    const v = { ...vault, lastRebalanceAt: NOW - 599 };
    expect(routeDecision(input({}, { vault: v }))).toEqual({
      mode: "hold",
      reason: `cooldown until ${NOW + 1}`,
      deferred: true,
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

  it("cooldown does not hide an over-limit trade: it is still proposed", () => {
    const v = { ...vault, lastRebalanceAt: NOW - 1 };
    expect(
      routeDecision(input({ amountIn: (101n * HBAR).toString() }, { vault: v })),
    ).toMatchObject({ mode: "propose", reason: "above maxPerTrade" });
  });

  it("uses the fee the vault pins for the token, not a default", () => {
    const r = routeDecision(
      input({}, { vault: { ...vault, usdcConfig: { ...usdcConfig, fee: 1500 } } }),
    );
    expect(r.trade?.fee).toBe(1500);
  });

  it("token per-trade cap: exactly maxInPerTrade USDC rebalances, one unit above proposes", () => {
    const d = { sell: "USDC" as const, buy: "HBAR" as const };
    expect(
      routeDecision(input({ ...d, amountIn: "150000000" }, { quoteOut: 50n * HBAR })).mode,
    ).toBe("rebalance");
    expect(
      routeDecision(input({ ...d, amountIn: "150000001" }, { quoteOut: 50n * HBAR })),
    ).toMatchObject({ mode: "propose", reason: "above USDC maxInPerTrade" });
  });

  it("token daily cap: filling the remaining USDC cap exactly rebalances, beyond proposes", () => {
    const d = { sell: "USDC" as const, buy: "HBAR" as const };
    const v = { ...vault, usdcConfig: { ...usdcConfig, usedToday: 300_000_000n } };
    expect(
      routeDecision(input({ ...d, amountIn: "100000000" }, { quoteOut: 50n * HBAR, vault: v }))
        .mode,
    ).toBe("rebalance");
    expect(
      routeDecision(input({ ...d, amountIn: "100000001" }, { quoteOut: 50n * HBAR, vault: v })),
    ).toMatchObject({ mode: "propose", reason: "above remaining USDC daily cap" });
  });

  it("both caps apply to a token sale: HBAR-value limit binds even when the token caps fit", () => {
    const d = { sell: "USDC" as const, buy: "HBAR" as const, amountIn: "10000000" };
    expect(routeDecision(input(d, { quoteOut: 100n * HBAR + 1n }))).toMatchObject({
      mode: "propose",
      reason: "above maxPerTrade",
    });
  });

  it("token caps do not apply when selling HBAR", () => {
    const v = { ...vault, usdcConfig: { ...usdcConfig, maxInPerTrade: 0n, dailyInLimit: 0n } };
    expect(routeDecision(input({}, { vault: v })).mode).toBe("rebalance");
  });

  it("a token the vault does not allow is held", () => {
    const v = { ...vault, usdcConfig: { ...usdcConfig, allowed: false } };
    expect(routeDecision(input({}, { vault: v }))).toEqual({
      mode: "hold",
      reason: "USDC is not allowed in the vault",
    });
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
