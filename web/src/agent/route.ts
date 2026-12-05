/**
 * Route (pure): a valid decision + its quote + the vault state → rebalance, propose or hold.
 * Mirrors the vault's checks so the agent proposes instead of sending a trade the vault would refuse.
 */
import { zeroAddress, type Address } from "viem";
import type { Decision } from "./decide";
import type { Trade, VaultState } from "./feeds";

export const REBALANCE_TTL_SEC = 10 * 60;
/** Proposals live 1 h on-chain; the deadline is re-checked at approval, so give it 2 h. */
export const PROPOSE_TTL_SEC = 2 * 60 * 60;

export type RouteInput = {
  decision: Decision;
  /** Expected output of the trade (QuoterV2), in the bought asset's smallest unit. */
  quoteOut: bigint;
  vault: Pick<VaultState, "policy" | "usedToday" | "lastRebalanceAt" | "paused" | "agentExpiry">;
  usdc: Address;
  fee: number;
  nowSec: number;
};

export type RouteResult =
  | { mode: "rebalance" | "propose"; trade: Trade; value: bigint; reason?: string }
  | { mode: "hold"; reason: string; invalid?: boolean; trade?: undefined };

export function minOutFor(quoteOut: bigint, maxSlippageBps: number): bigint {
  if (!Number.isInteger(maxSlippageBps) || maxSlippageBps < 0 || maxSlippageBps > 10_000)
    throw new Error("bad slippage bps");
  return (quoteOut * BigInt(10_000 - maxSlippageBps)) / 10_000n;
}

export function routeDecision(input: RouteInput): RouteResult {
  const { decision: d, quoteOut, vault, nowSec } = input;
  if (d.action === "hold") return { mode: "hold", reason: "model chose hold" };
  if (vault.paused) return { mode: "hold", reason: "vault is paused" };
  if (nowSec >= vault.agentExpiry) return { mode: "hold", reason: "agent key expired" };

  const amountIn = BigInt(d.amountIn);
  const minOut = minOutFor(quoteOut, vault.policy.maxSlippageBps);
  if (minOut === 0n)
    return { mode: "hold", reason: "quote too small: minOut rounds to zero", invalid: true };

  const sellHbar = d.sell === "HBAR";
  // HBAR value in tinybars: what is paid when selling HBAR, what is expected back when buying it.
  const value = sellHbar ? amountIn : quoteOut;

  const withinTrade = value <= vault.policy.maxPerTrade;
  const withinDay = vault.usedToday + value <= vault.policy.dailyLimit;
  const readyAt = vault.lastRebalanceAt + vault.policy.cooldown;
  const cooled = vault.lastRebalanceAt === 0 || nowSec >= readyAt;
  const mode = withinTrade && withinDay && cooled ? "rebalance" : "propose";

  const trade: Trade = {
    tokenIn: sellHbar ? zeroAddress : input.usdc,
    tokenOut: sellHbar ? input.usdc : zeroAddress,
    fee: input.fee,
    amountIn,
    minOut,
    deadline: BigInt(nowSec + (mode === "rebalance" ? REBALANCE_TTL_SEC : PROPOSE_TTL_SEC)),
  };
  const reason =
    mode === "rebalance"
      ? undefined
      : !withinTrade
        ? "above maxPerTrade"
        : !withinDay
          ? "above remaining daily allowance"
          : `cooldown until ${readyAt}`;
  return { mode, trade, value, ...(reason ? { reason } : {}) };
}
