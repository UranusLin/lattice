import { describe, expect, it } from "vitest";
import { parseState, tradeAssets } from "./state";

const sample = {
  at: 1796447429,
  vault: {
    address: "0x5A3Bf423B20353aB195f6601500F70ee63FC4F91",
    hbar: "2125349217",
    usdc: "17161880",
    usdcToken: "0x0000000000000000000000000000000000001549",
    policy: {
      maxPerTrade: "500000000",
      dailyLimit: "2000000000",
      maxSlippageBps: 300,
      cooldown: 60,
    },
    usedToday: "125349217",
    lastRebalanceAt: 1796447277,
    agent: "0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac",
    agentExpiry: 1797051985,
    paused: false,
    proposalCount: "2",
    pending: [
      {
        id: "2",
        trade: {
          tokenIn: "0x0000000000000000000000000000000000000000",
          tokenOut: "0x0000000000000000000000000000000000001549",
          fee: 3000,
          amountIn: "800000000",
          minOut: "15000000",
          deadline: "1796450000",
        },
        recordHash: `0x${"ab".repeat(32)}`,
        expiresAt: 1796451000,
      },
    ],
  },
  market: {
    feed: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
    decimals: 8,
    price: "0.04484126",
    answer: "4484126",
    roundId: "18446744073709599512",
    updatedAt: 1796447336,
    ageSec: 93,
    stale: false,
    volatility: 0.0052,
    trend: 0.03,
    rounds: [{ roundId: "18446744073709599501", answer: "4351837", updatedAt: "1796439506" }],
  },
  pool: { fee: 3000, usdcPerHbar: "1960477" },
  topicId: "0.0.11740091",
};

describe("parseState", () => {
  it("turns string bigints into bigint", () => {
    const s = parseState(sample);
    expect(s.vault.hbar).toBe(2125349217n);
    expect(s.vault.pending[0].id).toBe(2n);
    expect(s.vault.pending[0].trade.amountIn).toBe(800000000n);
    expect(s.market.rounds[0].roundId).toBe(18446744073709599501n);
    expect(s.market.rounds[0].updatedAt).toBe(1796439506);
    expect(s.pool.usdcPerHbar).toBe(1960477n);
    expect(s.topicId).toBe("0.0.11740091");
  });
  it("reads the newer owner and token-cap fields when present", () => {
    const s = parseState({
      ...sample,
      vault: {
        ...sample.vault,
        owner: "0x120DCB368F6EFED49f13009E0B7B609A6b11Ce91",
        ownerPqKey: "0x99cceF6f295f663a0Ea0E80810fEBC150aB5eF85",
        pqNonce: "2",
        usdcConfig: {
          token: "0x0000000000000000000000000000000000001549",
          allowed: true,
          fee: 3000,
          maxInPerTrade: "10000000",
          dailyInLimit: "30000000",
          usedToday: "500000",
        },
      },
    });
    expect(s.vault.pqNonce).toBe(2n);
    expect(s.vault.usdcConfig).toMatchObject({
      allowed: true,
      maxInPerTrade: 10000000n,
      usedToday: 500000n,
    });
    expect(parseState(sample).vault.usdcConfig).toBeUndefined();
  });
  it("accepts a missing pool quote", () => {
    expect(
      parseState({ ...sample, pool: { fee: 3000, usdcPerHbar: null } }).pool.usdcPerHbar,
    ).toBeNull();
  });
  it("rejects malformed amounts", () => {
    expect(() => parseState({ ...sample, vault: { ...sample.vault, hbar: "1.5" } })).toThrow(
      /vault.hbar/,
    );
    expect(() => parseState({ error: "x" })).toThrow();
  });
  it("trade sides", () => {
    expect(tradeAssets(parseState(sample).vault.pending[0].trade)).toEqual({
      sell: "HBAR",
      buy: "USDC",
    });
  });
});
