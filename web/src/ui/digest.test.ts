import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  allowTokenDigest,
  approveDigest,
  setAgentDigest,
  setPolicyDigest,
  unpauseDigest,
  type DigestContext,
} from "./digest";

// Inputs from contracts/script/gen-fixtures/gen.ts (shared with contracts/test/VaultPq.t.sol, which
// asserts the vault produces the same digests). Expected values from contracts/test/fixtures/.
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../../../contracts/test/fixtures/mldsa65.json"), "utf8"),
) as { approveDigest: string; setAgentDigest: string; allowTokenDigest: string };

const VAULT = "0x1a77000000000000000000000000000000000001" as const;
const TOKEN = "0x1a77000000000000000000000000000000000002" as const;
const AGENT = "0x1a77000000000000000000000000000000000003" as const;
const T0 = 1_765_000_000n;
const HBAR = 100_000_000n;
const ctx = (nonce: bigint): DigestContext => ({ chainId: 31337n, vault: VAULT, nonce });

describe("vault digests (browser rebuild)", () => {
  // gen.ts order: allowToken at nonce 0, setAgent at nonce 1, approve(1) at nonce 2.
  it("allowToken matches the contract fixture", () => {
    expect(allowTokenDigest(ctx(0n), TOKEN, 1500, 1_000_000_000n, 1_500_000_000n)).toBe(
      fixture.allowTokenDigest,
    );
  });

  it("setAgent matches the contract fixture", () => {
    expect(setAgentDigest(ctx(1n), AGENT, T0 + 30n * 86400n)).toBe(fixture.setAgentDigest);
  });

  it("approve matches the contract fixture", () => {
    const trade = {
      tokenIn: "0x0000000000000000000000000000000000000000" as const,
      tokenOut: TOKEN,
      fee: 1500,
      amountIn: 500n * HBAR,
      minOut: 500n * HBAR,
      deadline: T0 + 7200n,
    };
    expect(approveDigest(ctx(2n), 1n, trade)).toBe(fixture.approveDigest);
  });

  it("binds every input: trade, id, nonce, vault and chain", () => {
    const trade = {
      tokenIn: "0x0000000000000000000000000000000000000000" as const,
      tokenOut: TOKEN,
      fee: 1500,
      amountIn: 500n * HBAR,
      minOut: 500n * HBAR,
      deadline: T0 + 7200n,
    };
    const base = approveDigest(ctx(1n), 1n, trade);
    expect(approveDigest(ctx(1n), 1n, { ...trade, minOut: trade.minOut - 1n })).not.toBe(base);
    expect(approveDigest(ctx(1n), 2n, trade)).not.toBe(base);
    expect(approveDigest(ctx(2n), 1n, trade)).not.toBe(base);
    expect(approveDigest({ ...ctx(1n), chainId: 296n }, 1n, trade)).not.toBe(base);
  });

  it("policy and unpause digests differ per tag and nonce", () => {
    const p = { maxPerTrade: 5n * HBAR, dailyLimit: 20n * HBAR, maxSlippageBps: 300, cooldown: 60 };
    expect(setPolicyDigest(ctx(0n), p)).not.toBe(setPolicyDigest(ctx(1n), p));
    expect(unpauseDigest(ctx(0n))).not.toBe(setPolicyDigest(ctx(0n), p));
  });
});
