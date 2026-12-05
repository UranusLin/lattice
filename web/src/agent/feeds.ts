/**
 * Read side of the agent: Chainlink HBAR/USD rounds, vault state, SaucerSwap V2 quotes.
 * All amounts are bigint; HBAR is tinybars, USDC is 6-decimal base units.
 */
import {
  createPublicClient,
  encodePacked,
  http,
  zeroAddress,
  type Address,
  type PublicClient,
} from "viem";
import { aggregatorV3Abi, erc20Abi, quoterV2Abi, vaultAbi } from "../lib/chain/abis";
import { addresses, HBAR_DECIMALS } from "../lib/chain/addresses";
import { formatUnitsStr, hederaTestnet, weiToTinybars } from "../lib/chain/hedera";

export const STALE_AFTER_SEC = 26 * 60 * 60;
export const DEFAULT_ROUNDS = 12;

export function publicClient(): PublicClient {
  return createPublicClient({
    chain: hederaTestnet(),
    transport: http(undefined, { retryCount: 2, timeout: 20_000 }),
  });
}

// ---------------------------------------------------------------- Chainlink

export type Round = { roundId: bigint; answer: bigint; updatedAt: bigint };

/** What the round walker needs; the viem adapter below implements it, tests use a fake. */
export interface FeedReader {
  decimals(): Promise<number>;
  latest(): Promise<Round>;
  /** null when the round does not exist (revert or updatedAt == 0). */
  round(roundId: bigint): Promise<Round | null>;
}

export function chainlinkReader(client: PublicClient, feed: Address): FeedReader {
  const toRound = (r: readonly [bigint, bigint, bigint, bigint, bigint]): Round => ({
    roundId: r[0],
    answer: r[1],
    updatedAt: r[3],
  });
  return {
    decimals: () =>
      client.readContract({ address: feed, abi: aggregatorV3Abi, functionName: "decimals" }),
    latest: async () =>
      toRound(
        await client.readContract({
          address: feed,
          abi: aggregatorV3Abi,
          functionName: "latestRoundData",
        }),
      ),
    round: async (roundId) => {
      try {
        const r = toRound(
          await client.readContract({
            address: feed,
            abi: aggregatorV3Abi,
            functionName: "getRoundData",
            args: [roundId],
          }),
        );
        return r.updatedAt === 0n ? null : r;
      } catch {
        return null;
      }
    },
  };
}

const AGG_MASK = (1n << 64n) - 1n;

/**
 * Last `n` rounds, oldest first. Proxy round ids are `phaseId << 64 | aggregatorRoundId`; the walk
 * stays inside the latest phase, skips missing rounds and gives up after `n * 3` probes.
 */
export async function walkRounds(reader: FeedReader, n: number = DEFAULT_ROUNDS): Promise<Round[]> {
  const latest = await reader.latest();
  const rounds: Round[] = [latest];
  const phase = latest.roundId >> 64n;
  let agg = (latest.roundId & AGG_MASK) - 1n;
  let probes = 0;
  const maxProbes = n * 3;
  while (rounds.length < n && agg >= 1n && probes < maxProbes) {
    const batch: bigint[] = [];
    for (
      let i = 0;
      i < n - rounds.length && agg >= 1n && probes < maxProbes;
      i++, agg--, probes++
    ) {
      batch.push((phase << 64n) | agg);
    }
    const got = await Promise.all(batch.map((id) => reader.round(id)));
    for (const r of got) if (r && r.answer > 0n && rounds.length < n) rounds.push(r);
  }
  return rounds.reverse();
}

/** Sample standard deviation of log returns between consecutive prices (fraction, e.g. 0.012). */
export function realisedVolatility(prices: number[]): number {
  const rets: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    if (prices[i - 1] > 0 && prices[i] > 0) rets.push(Math.log(prices[i] / prices[i - 1]));
  }
  if (rets.length < 2) return 0;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(variance);
}

/** (last − first) / first as a fraction; 0 when fewer than two prices. */
export function trend(prices: number[]): number {
  if (prices.length < 2 || prices[0] <= 0) return 0;
  return (prices[prices.length - 1] - prices[0]) / prices[0];
}

export type MarketSummary = {
  feed: Address;
  decimals: number;
  /** Latest price as a decimal string (USD per HBAR). */
  price: string;
  answer: bigint;
  roundId: bigint;
  updatedAt: number;
  ageSec: number;
  stale: boolean;
  rounds: Round[];
  /** Fractions, e.g. 0.0123 = 1.23 %. */
  volatility: number;
  trend: number;
};

export async function readMarket(
  reader: FeedReader,
  opts: { n?: number; nowSec: number; feed: Address },
): Promise<MarketSummary> {
  const [decimals, rounds] = await Promise.all([
    reader.decimals(),
    walkRounds(reader, opts.n ?? DEFAULT_ROUNDS),
  ]);
  const last = rounds[rounds.length - 1];
  const scale = 10 ** decimals;
  const prices = rounds.map((r) => Number(r.answer) / scale);
  const updatedAt = Number(last.updatedAt);
  const ageSec = Math.max(0, opts.nowSec - updatedAt);
  return {
    feed: opts.feed,
    decimals,
    price: formatUnitsStr(last.answer, decimals),
    answer: last.answer,
    roundId: last.roundId,
    updatedAt,
    ageSec,
    stale: ageSec > STALE_AFTER_SEC,
    rounds,
    volatility: realisedVolatility(prices),
    trend: trend(prices),
  };
}

// ---------------------------------------------------------------- vault

export type Policy = {
  maxPerTrade: bigint;
  dailyLimit: bigint;
  maxSlippageBps: number;
  cooldown: number;
};

export type Trade = {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  amountIn: bigint;
  minOut: bigint;
  deadline: bigint;
};

export type PendingProposal = {
  id: bigint;
  trade: Trade;
  recordHash: `0x${string}`;
  expiresAt: number;
};

/** Per-token agent caps, in the token's own units (vault `tokenConfig(token)` + `tokenUsedToday`). */
export type TokenConfig = {
  token: Address;
  allowed: boolean;
  /** SaucerSwap pool fee pinned by the vault; every trade must use it. */
  fee: number;
  maxInPerTrade: bigint;
  dailyInLimit: bigint;
  usedToday: bigint;
};

export type VaultState = {
  address: Address;
  owner: Address;
  ownerPqKey: Address;
  pqNonce: bigint;
  /** tinybars */
  hbar: bigint;
  /** USDC base units (6 decimals) */
  usdc: bigint;
  usdcToken: Address;
  usdcConfig: TokenConfig;
  policy: Policy;
  usedToday: bigint;
  lastRebalanceAt: number;
  agent: Address;
  agentExpiry: number;
  paused: boolean;
  proposalCount: bigint;
  pending: PendingProposal[];
};

const MAX_PROPOSALS_SCANNED = 20n;

export async function readVault(
  client: PublicClient,
  vault: Address,
  opts: { usdc?: Address; nowSec: number },
): Promise<VaultState> {
  const usdcToken = opts.usdc ?? addresses().usdc;
  const v = { address: vault, abi: vaultAbi } as const;
  const [
    weibars,
    usdc,
    policy,
    usedToday,
    lastRebalanceAt,
    agent,
    agentExpiry,
    paused,
    proposalCount,
    owner,
    ownerPqKey,
    pqNonce,
    tokenConfig,
    tokenUsedToday,
  ] = await Promise.all([
    client.getBalance({ address: vault }),
    client.readContract({
      address: usdcToken,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [vault],
    }),
    client.readContract({ ...v, functionName: "policy" }),
    client.readContract({ ...v, functionName: "usedToday" }),
    client.readContract({ ...v, functionName: "lastRebalanceAt" }),
    client.readContract({ ...v, functionName: "agent" }),
    client.readContract({ ...v, functionName: "agentExpiry" }),
    client.readContract({ ...v, functionName: "paused" }),
    client.readContract({ ...v, functionName: "proposalCount" }),
    client.readContract({ ...v, functionName: "owner" }),
    client.readContract({ ...v, functionName: "ownerPqKey" }),
    client.readContract({ ...v, functionName: "pqNonce" }),
    client.readContract({ ...v, functionName: "tokenConfig", args: [usdcToken] }),
    client.readContract({ ...v, functionName: "tokenUsedToday", args: [usdcToken] }),
  ]);
  const [allowed, fee, maxInPerTrade, dailyInLimit] = tokenConfig;
  const ids: bigint[] = [];
  for (let id = proposalCount; id >= 1n && proposalCount - id < MAX_PROPOSALS_SCANNED; id--)
    ids.push(id);
  const proposals = await Promise.all(
    ids.map((id) => client.readContract({ ...v, functionName: "getProposal", args: [id] })),
  );
  const pending: PendingProposal[] = [];
  proposals.forEach((p, i) => {
    // Status enum: 0 None, 1 Pending, 2 Executed, 3 Rejected.
    if (p.status === 1 && Number(p.expiresAt) > opts.nowSec) {
      pending.push({
        id: ids[i],
        trade: { ...p.trade, fee: Number(p.trade.fee), deadline: BigInt(p.trade.deadline) },
        recordHash: p.recordHash,
        expiresAt: Number(p.expiresAt),
      });
    }
  });
  return {
    address: vault,
    owner,
    ownerPqKey,
    pqNonce,
    hbar: weiToTinybars(weibars),
    usdc,
    usdcToken,
    usdcConfig: {
      token: usdcToken,
      allowed,
      fee: Number(fee),
      maxInPerTrade,
      dailyInLimit,
      usedToday: tokenUsedToday,
    },
    policy: {
      maxPerTrade: policy.maxPerTrade,
      dailyLimit: policy.dailyLimit,
      maxSlippageBps: Number(policy.maxSlippageBps),
      cooldown: Number(policy.cooldown),
    },
    usedToday,
    lastRebalanceAt: Number(lastRebalanceAt),
    agent,
    agentExpiry: Number(agentExpiry),
    paused,
    proposalCount,
    pending,
  };
}

// ---------------------------------------------------------------- quotes

/** `address(0)` stands for HBAR, as in the vault's Trade; the path uses the WHBAR token instead. */
export function swapPath(
  tokenIn: Address,
  tokenOut: Address,
  fee: number,
  whbar: Address,
): `0x${string}` {
  const a = tokenIn === zeroAddress ? whbar : tokenIn;
  const b = tokenOut === zeroAddress ? whbar : tokenOut;
  return encodePacked(["address", "uint24", "address"], [a, fee, b]);
}

/** Expected output of an exact-input swap through SaucerSwap V2 QuoterV2 (eth_call, no gas). */
export async function quote(
  client: PublicClient,
  args: { tokenIn: Address; tokenOut: Address; fee: number; amountIn: bigint },
): Promise<bigint> {
  const a = addresses();
  const { result } = await client.simulateContract({
    address: a.quoterV2,
    abi: quoterV2Abi,
    functionName: "quoteExactInput",
    args: [swapPath(args.tokenIn, args.tokenOut, args.fee, a.whbar), args.amountIn],
  });
  return result[0];
}

export const ONE_HBAR = 10n ** BigInt(HBAR_DECIMALS);
