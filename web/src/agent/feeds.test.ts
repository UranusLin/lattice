import { describe, expect, it } from "vitest";
import {
  readMarket,
  realisedVolatility,
  STALE_AFTER_SEC,
  swapPath,
  trend,
  walkRounds,
  type FeedReader,
  type Round,
} from "./feeds";
import { bandFor, suggest } from "./mandate";

const PHASE = 3n << 64n;

function fakeReader(
  rounds: Map<bigint, Round>,
  latestId: bigint,
  decimals = 8,
): FeedReader & { calls: bigint[] } {
  const calls: bigint[] = [];
  return {
    calls,
    decimals: async () => decimals,
    latest: async () => rounds.get(latestId)!,
    round: async (id) => {
      calls.push(id);
      return rounds.get(id) ?? null;
    },
  };
}

function seq(ids: number[], price = (i: number) => 5_000_000n + BigInt(i)): Map<bigint, Round> {
  return new Map(
    ids.map((i) => [
      PHASE | BigInt(i),
      { roundId: PHASE | BigInt(i), answer: price(i), updatedAt: BigInt(1000 + i) },
    ]),
  );
}

describe("walkRounds", () => {
  it("walks back inside the phase and returns oldest first", async () => {
    const r = await walkRounds(fakeReader(seq([1, 2, 3, 4, 5, 6]), PHASE | 6n), 4);
    expect(r.map((x) => x.roundId & 0xffffn)).toEqual([3n, 4n, 5n, 6n]);
    expect(r.every((x) => x.roundId >> 64n === 3n)).toBe(true);
  });

  it("skips missing rounds", async () => {
    const r = await walkRounds(fakeReader(seq([1, 2, 4, 7, 9, 10]), PHASE | 10n), 4);
    expect(r.map((x) => Number(x.roundId & 0xffffn))).toEqual([4, 7, 9, 10]);
  });

  it("stops at round 1 of the phase and bounds the probes", async () => {
    const short = await walkRounds(fakeReader(seq([1, 2]), PHASE | 2n), 12);
    expect(short).toHaveLength(2);
    const sparse = fakeReader(seq([100]), PHASE | 100n);
    const r = await walkRounds(sparse, 4);
    expect(r).toHaveLength(1);
    expect(sparse.calls.length).toBeLessThanOrEqual(12);
    expect(sparse.calls.every((id) => id > PHASE)).toBe(true); // never probes aggregator round 0
  });

  it("ignores rounds with a non-positive answer", async () => {
    const m = seq([1, 2, 3]);
    m.set(PHASE | 2n, { roundId: PHASE | 2n, answer: 0n, updatedAt: 5n });
    const r = await walkRounds(fakeReader(m, PHASE | 3n), 3);
    expect(r.map((x) => Number(x.roundId & 0xffn))).toEqual([1, 3]);
  });
});

describe("volatility and trend", () => {
  it("is zero for flat or too-short series", () => {
    expect(realisedVolatility([1, 1, 1, 1])).toBe(0);
    expect(realisedVolatility([1, 2])).toBe(0); // one return: no sample stdev
    expect(trend([5])).toBe(0);
  });

  it("matches a hand computation", () => {
    const p = [100, 110, 99];
    const r1 = Math.log(1.1);
    const r2 = Math.log(0.9);
    const mean = (r1 + r2) / 2;
    const sd = Math.sqrt(((r1 - mean) ** 2 + (r2 - mean) ** 2) / 1);
    expect(realisedVolatility(p)).toBeCloseTo(sd, 12);
    expect(trend(p)).toBeCloseTo(-0.01, 12);
  });

  it("readMarket derives price string, age and staleness", async () => {
    const reader = fakeReader(
      seq([1, 2, 3], (i) => 4_461_633n + BigInt(i)),
      PHASE | 3n,
    );
    const m = await readMarket(reader, {
      nowSec: 1003 + 60,
      feed: "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a",
    });
    expect(m.price).toBe("0.04461636");
    expect(m.ageSec).toBe(60);
    expect(m.stale).toBe(false);
    const old = await readMarket(reader, { nowSec: 1003 + STALE_AFTER_SEC + 1, feed: m.feed });
    expect(old.stale).toBe(true);
  });
});

describe("swapPath", () => {
  it("substitutes WHBAR for address(0)", () => {
    const whbar = "0x0000000000000000000000000000000000003ad2";
    const usdc = "0x0000000000000000000000000000000000001549";
    expect(swapPath("0x0000000000000000000000000000000000000000", usdc, 3000, whbar)).toBe(
      `${whbar}000bb8${usdc.slice(2)}`,
    );
  });
});

describe("mandate", () => {
  it("narrows the band as volatility rises and tilts with trend", () => {
    expect(bandFor(0.001, 0)).toMatchObject({ regime: "calm", halfWidth: 0.2, centre: 0.5 });
    expect(bandFor(0.01, 0.05)).toMatchObject({ regime: "normal", halfWidth: 0.15, centre: 0.55 });
    expect(bandFor(0.02, -0.05)).toMatchObject({
      regime: "volatile",
      halfWidth: 0.1,
      centre: 0.45,
    });
  });

  it("suggests the trade back to the centre in the right units", () => {
    const band = bandFor(0.001, 0); // 30–70 %, centre 50 %
    const ONE = 100_000_000n;
    // 2 USDC per HBAR; 90 HBAR + 20 USDC (=10 HBAR) → 90 % HBAR → sell 40 HBAR
    expect(suggest(90n * ONE, 20_000_000n, 2_000_000n, band)).toMatchObject({
      action: "rebalance",
      sell: "HBAR",
      amountIn: 40n * ONE,
    });
    // 10 HBAR + 180 USDC (=90 HBAR) → 10 % → buy 40 HBAR with 80 USDC
    expect(suggest(10n * ONE, 180_000_000n, 2_000_000n, band)).toMatchObject({
      action: "rebalance",
      sell: "USDC",
      amountIn: 80_000_000n,
    });
    expect(suggest(50n * ONE, 100_000_000n, 2_000_000n, band)).toMatchObject({ action: "hold" });
  });
});
