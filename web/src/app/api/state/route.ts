/**
 * GET /api/state — vault state + market summary for the dashboard, cached in memory for ~15 s.
 * Bigints are serialised as decimal strings.
 */
import { connection } from "next/server";
import {
  chainlinkReader,
  ONE_HBAR,
  publicClient,
  quote,
  readMarket,
  readVault,
} from "../../../agent/feeds";
import { ConfigError, vaultAddress } from "../../../agent/runtime";
import { toJsonSafe } from "../../../agent/serialize";
import { addresses, poolFee } from "../../../lib/chain/addresses";
import { zeroAddress } from "viem";

const TTL_MS = 15_000;
let cache: { at: number; body: unknown } | null = null;
let inflight: Promise<unknown> | null = null;

async function load(): Promise<unknown> {
  const client = publicClient();
  const a = addresses();
  const now = Math.floor(Date.now() / 1000);
  const vault = vaultAddress();
  const [market, state, usdcPerHbar] = await Promise.all([
    readMarket(chainlinkReader(client, a.chainlinkHbarUsd), {
      nowSec: now,
      feed: a.chainlinkHbarUsd,
    }),
    readVault(client, vault, { usdc: a.usdc, nowSec: now }),
    quote(client, {
      tokenIn: zeroAddress,
      tokenOut: a.usdc,
      fee: poolFee(),
      amountIn: ONE_HBAR,
    }).catch(() => null),
  ]);
  const { rounds, ...summary } = market;
  return toJsonSafe({
    at: now,
    vault: state,
    market: {
      ...summary,
      rounds: rounds.map((r) => ({ roundId: r.roundId, answer: r.answer, updatedAt: r.updatedAt })),
    },
    pool: { fee: poolFee(), usdcPerHbar },
    topicId: process.env.HCS_TOPIC_ID ?? null,
  });
}

export async function GET() {
  await connection();
  try {
    if (cache && Date.now() - cache.at < TTL_MS) return Response.json(cache.body);
    inflight ??= load().finally(() => {
      inflight = null;
    });
    const body = await inflight;
    cache = { at: Date.now(), body };
    return Response.json(body);
  } catch (e) {
    if (e instanceof ConfigError) return Response.json({ error: e.message }, { status: 503 });
    return Response.json(
      { error: e instanceof Error ? e.message.slice(0, 300) : "state read failed" },
      { status: 502 },
    );
  }
}
