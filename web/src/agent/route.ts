/**
 * Route (pure): a valid decision + its quote + the vault state → rebalance, propose or hold.
 * Mirrors the vault's checks so the agent never sends a trade the vault would refuse.
 *
 * - Over a limit (HBAR-value per trade or remaining day, or the sold token's own per-trade or
 *   remaining daily cap) → `propose`: only the owner can approve trades outside the limits.
 * - Within every limit but inside the cooldown → `hold` with `deferred` (outcome status
 *   "deferred"). Never a proposal: approving it would bypass the limits for a trade that only
 *   had to wait.
 * - Otherwise → `rebalance`. The pool fee is the one the vault pins for the token.
 */
import { zeroAddress } from "viem";
import type { Decision } from "./decide";
import type { Trade, VaultState } from "./feeds";

export const REBALANCE_TTL_SEC = 10 * 60;
/** Proposals live 1 h on-chain; the deadline is re-checked at approval, so give it 2 h. */
export const PROPOSE_TTL_SEC = 2 * 60 * 60;

export type RouteInput = {
  decision: Decision;
  /** Expected output of the trade (QuoterV2), in the bought asset's smallest unit. */
  quoteOut: bigint;
  vault: Pick<
    VaultState,
    "policy" | "usedToday" | "lastRebalanceAt" | "paused" | "agentExpiry" | "usdcConfig"
  >;
  nowSec: number;
};

export type RouteResult =
  | { mode: "rebalance" | "propose"; trade: Trade; value: bigint; reason?: string }
  | {
      mode: "hold";
      reason: string;
      /** The decision cannot be executed as made (recorded as invalid). */
      invalid?: boolean;
      /** Within limits, waiting only for the cooldown (recorded as deferred). */
      deferred?: boolean;
      trade?: undefined;
    };

export function minOutFor(quoteOut: bigint, maxSlippageBps: number): bigint {
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > 10_000)
    throw new Error("bad slippage bps");
  return (quoteOut * BigInt(10_000 - maxSlippageBps)) / 10_000n;
}

/** First limit the trade exceeds, or null. Order: HBAR-value caps, then the token's own caps. */
export function overLimit(
  vault: RouteInput["vault"],
  sellHbar: boolean,
  amountIn: bigint,
  value: bigint,
): string | null {
  const p = vault.policy;
  if (value > p.maxPerTrade) return "above maxPerTrade";
  if (vault.usedToday + value > p.dailyLimit) return "above remaining daily allowance";
  if (!sellHbar) {
    const c = vault.usdcConfig;
    if (amountIn > c.maxInPerTrade) return "above USDC maxInPerTrade";
    if (c.usedToday + amountIn > c.dailyInLimit) return "above remaining USDC daily cap";
  }
  return null;
}

export function routeDecision(input: RouteInput): RouteResult {
  const { decision: d, quoteOut, vault, nowSec } = input;
  if (d.action === "hold") return { mode: "hold", reason: "model chose hold" };
  if (vault.paused) return { mode: "hold", reason: "vault is paused" };
  if (nowSec >= vault.agentExpiry) return { mode: "hold", reason: "agent key expired" };
  if (!vault.usdcConfig.allowed)
    return { mode: "hold", reason: "USDC is not allowed in the vault" };

  const amountIn = BigInt(d.amountIn);
  const minOut = minOutFor(quoteOut, vault.policy.maxSlippageBps);
  if (minOut === 0n)
    return { mode: "hold", reason: "quote too small: minOut rounds to zero", invalid: true };

  const sellHbar = d.sell === "HBAR";
  // HBAR value in tinybars: what is paid when selling HBAR, what is expected back when buying it.
  const value = sellHbar ? amountIn : quoteOut;

  const over = overLimit(vault, sellHbar, amountIn, value);
  if (!over) {
    const readyAt = vault.lastRebalanceAt + vault.policy.cooldown;
    const cooled = vault.lastRebalanceAt === 0 || nowSec >= readyAt;
    if (!cooled) return { mode: "hold", reason: `cooldown until ${readyAt}`, deferred: true };
  }
  const mode = over ? "propose" : "rebalance";

  const usdc = vault.usdcConfig.token;
  const trade: Trade = {
    tokenIn: sellHbar ? zeroAddress : usdc,
    tokenOut: sellHbar ? usdc : zeroAddress,
    fee: vault.usdcConfig.fee,
    amountIn,
    minOut,
    deadline: BigInt(nowSec + (mode === "rebalance" ? REBALANCE_TTL_SEC : PROPOSE_TTL_SEC)),
  };
  return { mode, trade, value, ...(over ? { reason: over } : {}) };
}
