import { describe, expect, it } from "vitest";
import { buildUserPrompt, DECISION_JSON_SCHEMA, validateDecision } from "./decide";

const balances = { HBAR: 1_000_00000000n, USDC: 50_000000n };
const good = {
  action: "rebalance",
  sell: "HBAR",
  buy: "USDC",
  amountIn: "500000000",
  rationale: "share above band",
  confidence: 0.7,
};

describe("validateDecision", () => {
  it("accepts a well-formed rebalance within balance", () => {
    const r = validateDecision(good, { balances });
    expect(r.ok).toBe(true);
  });

  it("accepts amountIn exactly equal to the balance", () => {
    expect(validateDecision({ ...good, amountIn: balances.HBAR.toString() }, { balances }).ok).toBe(
      true,
    );
    expect(
      validateDecision({ ...good, amountIn: (balances.HBAR + 1n).toString() }, { balances }),
    ).toEqual({
      ok: false,
      reason: expect.stringContaining("exceeds HBAR balance"),
    });
  });

  it("checks the balance of the sold asset", () => {
    const r = validateDecision(
      { ...good, sell: "USDC", buy: "HBAR", amountIn: "50000001" },
      { balances },
    );
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining("USDC balance") });
  });

  it("rejects sell == buy", () => {
    expect(validateDecision({ ...good, buy: "HBAR" }, { balances })).toEqual({
      ok: false,
      reason: "sell and buy are the same asset",
    });
  });

  it("rejects zero, negative, hex, decimal, whitespace and empty amounts", () => {
    expect(validateDecision({ ...good, amountIn: "0" }, { balances })).toMatchObject({
      ok: false,
      reason: expect.stringContaining("greater than zero"),
    });
    for (const amountIn of ["-5", "0x10", "1.5", " 10", "", "1e9"]) {
      expect(validateDecision({ ...good, amountIn }, { balances }).ok, amountIn).toBe(false);
    }
    expect(validateDecision({ ...good, amountIn: 500 }, { balances }).ok).toBe(false);
  });

  it("rejects assets outside the schema or the allowlist", () => {
    expect(validateDecision({ ...good, buy: "SAUCE" }, { balances }).ok).toBe(false);
    expect(validateDecision(good, { balances, allowlist: ["HBAR"] })).toEqual({
      ok: false,
      reason: "asset not in allowlist",
    });
  });

  it("rejects extra keys, long rationale, out-of-range confidence and non-objects", () => {
    expect(validateDecision({ ...good, extra: 1 }, { balances }).ok).toBe(false);
    expect(validateDecision({ ...good, rationale: "x".repeat(401) }, { balances }).ok).toBe(false);
    expect(validateDecision({ ...good, rationale: "x".repeat(400) }, { balances }).ok).toBe(true);
    expect(validateDecision({ ...good, confidence: 1.01 }, { balances }).ok).toBe(false);
    expect(validateDecision({ ...good, confidence: -0.1 }, { balances }).ok).toBe(false);
    expect(validateDecision(null, { balances }).ok).toBe(false);
    expect(validateDecision({ modelError: "refused" }, { balances }).ok).toBe(false);
  });

  it("does not apply trade checks to hold (amount 0 and same asset are fine)", () => {
    expect(
      validateDecision({ ...good, action: "hold", amountIn: "0", buy: "HBAR" }, { balances }).ok,
    ).toBe(true);
    // but the shape still has to be right
    expect(validateDecision({ ...good, action: "hold", amountIn: "" }, { balances }).ok).toBe(
      false,
    );
  });
});

describe("prompt + schema", () => {
  it("schema is strict-compatible (no extra props, all required)", () => {
    expect(DECISION_JSON_SCHEMA.additionalProperties).toBe(false);
    expect([...DECISION_JSON_SCHEMA.required].sort()).toEqual(
      Object.keys(DECISION_JSON_SCHEMA.properties).sort(),
    );
  });

  it("user prompt carries the input JSON", () => {
    const p = buildUserPrompt({ now: 1 } as never);
    expect(p).toContain('"now": 1');
  });
});
