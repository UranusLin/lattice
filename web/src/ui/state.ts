/**
 * The JSON shape of GET /api/state (bigints arrive as decimal strings) and a strict parser into bigints.
 * Mirrors agent/feeds.ts `VaultState` / `MarketSummary` after `toJsonSafe`.
 */
import type { Address } from "viem";
import { toBigInt } from "./format";

export type ApiProposal = {
  id: bigint;
  trade: {
    tokenIn: Address;
    tokenOut: Address;
    fee: number;
    amountIn: bigint;
    minOut: bigint;
    deadline: bigint;
  };
  recordHash: `0x${string}`;
  expiresAt: number;
};

/** Agent caps on selling a token, in the token's own units (vault `tokenConfig` + `tokenUsedToday`). */
export type TokenCaps = {
  token: Address;
  allowed: boolean;
  fee: number;
  maxInPerTrade: bigint;
  dailyInLimit: bigint;
  usedToday: bigint;
};

export type DashboardState = {
  at: number;
  vault: {
    address: Address;
    /** Present when the server reads them (newer /api/state). */
    owner?: Address;
    ownerPqKey?: Address;
    pqNonce?: bigint;
    usdcConfig?: TokenCaps;
    hbar: bigint;
    usdc: bigint;
    usdcToken: Address;
    policy: { maxPerTrade: bigint; dailyLimit: bigint; maxSlippageBps: number; cooldown: number };
    usedToday: bigint;
    lastRebalanceAt: number;
    agent: Address;
    agentExpiry: number;
    paused: boolean;
    proposalCount: bigint;
    pending: ApiProposal[];
  };
  market: {
    feed: Address;
    decimals: number;
    price: string;
    answer: bigint;
    updatedAt: number;
    ageSec: number;
    stale: boolean;
    volatility: number;
    trend: number;
    rounds: { roundId: bigint; answer: bigint; updatedAt: number }[];
  };
  pool: { fee: number; usdcPerHbar: bigint | null };
  topicId: string | null;
};

type Obj = Record<string, unknown>;

function o(v: unknown, path: string): Obj {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error(`state: ${path} is not an object`);
  return v as Obj;
}
const big = (v: unknown, path: string): bigint => {
  try {
    return toBigInt(v as string);
  } catch {
    throw new Error(`state: ${path} is not an integer`);
  }
};
const num = (v: unknown, path: string): number => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  throw new Error(`state: ${path} is not a number`);
};
const addr = (v: unknown, path: string): Address => {
  if (typeof v !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(v))
    throw new Error(`state: ${path} is not an address`);
  return v as Address;
};

export function parseState(json: unknown): DashboardState {
  const root = o(json, "root");
  const v = o(root.vault, "vault");
  const p = o(v.policy, "vault.policy");
  const m = o(root.market, "market");
  const pool = root.pool ? o(root.pool, "pool") : {};
  const pending = Array.isArray(v.pending) ? v.pending : [];
  return {
    at: num(root.at, "at"),
    vault: {
      address: addr(v.address, "vault.address"),
      ...(v.owner !== undefined ? { owner: addr(v.owner, "vault.owner") } : {}),
      ...(v.ownerPqKey !== undefined ? { ownerPqKey: addr(v.ownerPqKey, "vault.ownerPqKey") } : {}),
      ...(v.pqNonce !== undefined ? { pqNonce: big(v.pqNonce, "vault.pqNonce") } : {}),
      ...(v.usdcConfig ? { usdcConfig: parseCaps(v.usdcConfig) } : {}),
      hbar: big(v.hbar, "vault.hbar"),
      usdc: big(v.usdc, "vault.usdc"),
      usdcToken: addr(v.usdcToken, "vault.usdcToken"),
      policy: {
        maxPerTrade: big(p.maxPerTrade, "policy.maxPerTrade"),
        dailyLimit: big(p.dailyLimit, "policy.dailyLimit"),
        maxSlippageBps: num(p.maxSlippageBps, "policy.maxSlippageBps"),
        cooldown: num(p.cooldown, "policy.cooldown"),
      },
      usedToday: big(v.usedToday, "vault.usedToday"),
      lastRebalanceAt: num(v.lastRebalanceAt, "vault.lastRebalanceAt"),
      agent: addr(v.agent, "vault.agent"),
      agentExpiry: num(v.agentExpiry, "vault.agentExpiry"),
      paused: v.paused === true,
      proposalCount: big(v.proposalCount, "vault.proposalCount"),
      pending: pending.map((x, i) => {
        const q = o(x, `pending[${i}]`);
        const t = o(q.trade, `pending[${i}].trade`);
        return {
          id: big(q.id, `pending[${i}].id`),
          trade: {
            tokenIn: addr(t.tokenIn, "trade.tokenIn"),
            tokenOut: addr(t.tokenOut, "trade.tokenOut"),
            fee: num(t.fee, "trade.fee"),
            amountIn: big(t.amountIn, "trade.amountIn"),
            minOut: big(t.minOut, "trade.minOut"),
            deadline: big(t.deadline, "trade.deadline"),
          },
          recordHash: String(q.recordHash) as `0x${string}`,
          expiresAt: num(q.expiresAt, `pending[${i}].expiresAt`),
        };
      }),
    },
    market: {
      feed: addr(m.feed, "market.feed"),
      decimals: num(m.decimals, "market.decimals"),
      price: String(m.price),
      answer: big(m.answer, "market.answer"),
      updatedAt: num(m.updatedAt, "market.updatedAt"),
      ageSec: num(m.ageSec, "market.ageSec"),
      stale: m.stale === true,
      volatility: num(m.volatility, "market.volatility"),
      trend: num(m.trend, "market.trend"),
      rounds: (Array.isArray(m.rounds) ? m.rounds : []).map((r, i) => {
        const rr = o(r, `rounds[${i}]`);
        return {
          roundId: big(rr.roundId, "round.roundId"),
          answer: big(rr.answer, "round.answer"),
          updatedAt: num(rr.updatedAt, "round.updatedAt"),
        };
      }),
    },
    pool: {
      fee: pool.fee === undefined ? 0 : num(pool.fee, "pool.fee"),
      usdcPerHbar: pool.usdcPerHbar == null ? null : big(pool.usdcPerHbar, "pool.usdcPerHbar"),
    },
    topicId: typeof root.topicId === "string" ? root.topicId : null,
  };
}

function parseCaps(x: unknown): TokenCaps {
  const c = o(x, "vault.usdcConfig");
  return {
    token: addr(c.token, "usdcConfig.token"),
    allowed: c.allowed === true,
    fee: num(c.fee, "usdcConfig.fee"),
    maxInPerTrade: big(c.maxInPerTrade, "usdcConfig.maxInPerTrade"),
    dailyInLimit: big(c.dailyInLimit, "usdcConfig.dailyInLimit"),
    usedToday: big(c.usedToday, "usdcConfig.usedToday"),
  };
}

const ZERO = "0x0000000000000000000000000000000000000000";

/** A trade side: address(0) is HBAR; anything else is the vault's USDC token. */
export function tradeAssets(t: { tokenIn: Address; tokenOut: Address }): {
  sell: "HBAR" | "USDC";
  buy: "HBAR" | "USDC";
} {
  const sell = t.tokenIn.toLowerCase() === ZERO ? "HBAR" : "USDC";
  return { sell, buy: sell === "HBAR" ? "USDC" : "HBAR" };
}
