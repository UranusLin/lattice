import { describe, expect, it } from "vitest";
import {
  bpsToPercent,
  formatAsset,
  formatDuration,
  formatUnits,
  formatUtc,
  fractionToPercent,
  parseAmount,
  shortHex,
  toBigInt,
  usageBps,
  valueSplit,
} from "./format";

describe("formatUnits", () => {
  it("formats tinybars with full precision and grouping", () => {
    expect(formatUnits(212534921700n, 8)).toBe("2,125.349217");
    expect(formatUnits(0n, 8)).toBe("0");
    expect(formatUnits(-150000000n, 8)).toBe("-1.5");
  });
  it("truncates, never rounds", () => {
    expect(formatUnits(199999999n, 8, { maxFraction: 2 })).toBe("1.99");
  });
  it("pads to minFraction", () => {
    expect(formatUnits(17000000n, 6, { maxFraction: 2, minFraction: 2 })).toBe("17.00");
  });
});

describe("formatAsset", () => {
  it("HBAR: 8 decimals, short has 4", () => {
    const f = formatAsset("2125349217", "HBAR");
    expect(f.full).toBe("21.25349217");
    expect(f.short).toBe("21.2534");
    expect(f.truncated).toBe(true);
    expect(f.base).toBe("2125349217");
  });
  it("USDC: 6 decimals, short has 2", () => {
    const f = formatAsset("17161880", "USDC");
    expect(f.full).toBe("17.16188");
    expect(f.short).toBe("17.16");
    expect(f.truncated).toBe(true);
    expect(formatAsset("17000000", "USDC")).toMatchObject({
      short: "17.00",
      full: "17",
      truncated: false,
    });
  });
  it("handles values beyond float precision exactly", () => {
    expect(formatAsset("123456789012345678901", "HBAR").full).toBe("1,234,567,890,123.45678901");
  });
  it("rejects non-integer strings", () => {
    expect(() => toBigInt("1.5")).toThrow();
    expect(() => toBigInt("abc")).toThrow();
  });
});

describe("parseAmount", () => {
  it("parses to base units", () => {
    expect(parseAmount("5", 8)).toBe(500000000n);
    expect(parseAmount("0.25", 8)).toBe(25000000n);
    expect(parseAmount(" 1,000.5 ", 6)).toBe(1000500000n);
    expect(parseAmount("3.", 6)).toBe(3000000n);
  });
  it("rejects bad input and excess precision", () => {
    expect(() => parseAmount("-1", 8)).toThrow();
    expect(() => parseAmount("1e3", 8)).toThrow();
    expect(() => parseAmount("0.000000001", 8)).toThrow(/8 decimal/);
  });
});

describe("percentages", () => {
  it("bps", () => {
    expect(bpsToPercent(300)).toBe("3.00 %");
    expect(bpsToPercent(7083)).toBe("70.83 %");
    expect(bpsToPercent(5, 1)).toBe("0.0 %");
  });
  it("fractions", () => {
    expect(fractionToPercent(0.0053, 2)).toBe("0.53 %");
    expect(fractionToPercent(0.0304, 2, true)).toBe("+3.04 %");
    expect(fractionToPercent(-0.00001, 2, true)).toBe("0.00 %");
    expect(fractionToPercent(Number.NaN)).toBe("n/a");
  });
});

describe("time", () => {
  it("durations", () => {
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(252)).toBe("4 min 12 s");
    expect(formatDuration(3600 * 3 + 300)).toBe("3 h 05 min");
    expect(formatDuration(86400 * 2 + 3600 * 4)).toBe("2 d 4 h");
    expect(formatDuration(-5)).toBe("0 s");
  });
  it("UTC timestamps", () => {
    expect(formatUtc(1796447308)).toBe("05 Dec 05:08:28 UTC");
    expect(formatUtc(1796447308, true)).toBe("05 Dec 2026 05:08:28 UTC");
  });
});

describe("misc", () => {
  it("shortHex", () => {
    expect(shortHex("0x5a3bf423b20353ab195f6601500f70ee63fc4f91")).toBe("0x5a3bf4…4f91");
    expect(shortHex("0x1234")).toBe("0x1234");
  });
  it("valueSplit at pool price", () => {
    // 21.25349217 HBAR at 1.960477 USDC/HBAR = 41.666 USDC; plus 17.16188 USDC.
    const s = valueSplit(2125349217n, 17161880n, 1960477n);
    expect(s.hbarInUsdc).toBe(41666982n);
    expect(s.totalInUsdc).toBe(58828862n);
    expect(s.hbarBps).toBe(7082);
    expect(valueSplit(1n, 1n, null).hbarBps).toBeNull();
    expect(valueSplit(0n, 0n, 5n).hbarBps).toBeNull();
  });
  it("usageBps clamps", () => {
    expect(usageBps(125349217n, 2000000000n)).toBe(626);
    expect(usageBps(3n, 2n)).toBe(10000);
    expect(usageBps(0n, 0n)).toBe(0);
  });
});
