/**
 * Read-only live check (no keys needed): Chainlink HBAR/USD rounds and a QuoterV2 quote.
 * Optional: VAULT_ADDRESS to read the vault too.
 *   pnpm tsx scripts/agent-read-check.ts
 */
import { existsSync } from "node:fs";
import { zeroAddress, type Address } from "viem";
import {
  chainlinkReader,
  ONE_HBAR,
  publicClient,
  quote,
  readMarket,
  readVault,
} from "../src/agent/feeds";
import { addresses, poolFee, USDC_DECIMALS } from "../src/lib/chain/addresses";
import { formatUnitsStr } from "../src/lib/chain/hedera";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main() {
  const client = publicClient();
  const a = addresses();
  const now = Math.floor(Date.now() / 1000);
  const m = await readMarket(chainlinkReader(client, a.chainlinkHbarUsd), {
    nowSec: now,
    feed: a.chainlinkHbarUsd,
  });
  console.log(
    `Chainlink HBAR/USD ${m.price} (round ${m.roundId}, updated ${new Date(m.updatedAt * 1000).toISOString()}, age ${Math.round(m.ageSec / 60)} min, stale=${m.stale})`,
  );
  console.log(
    `rounds=${m.rounds.length} volatility=${(m.volatility * 100).toFixed(3)}% trend=${(m.trend * 100).toFixed(3)}%`,
  );
  console.log(
    `  oldest round ${m.rounds[0].roundId} at ${new Date(Number(m.rounds[0].updatedAt) * 1000).toISOString()}`,
  );

  const amountIn = 10n * ONE_HBAR;
  const out = await quote(client, {
    tokenIn: zeroAddress,
    tokenOut: a.usdc,
    fee: poolFee(),
    amountIn,
  });
  console.log(`QuoterV2: 10 HBAR -> ${formatUnitsStr(out, USDC_DECIMALS)} USDC (fee ${poolFee()})`);
  const back = await quote(client, {
    tokenIn: a.usdc,
    tokenOut: zeroAddress,
    fee: poolFee(),
    amountIn: out,
  });
  console.log(
    `QuoterV2: ${formatUnitsStr(out, USDC_DECIMALS)} USDC -> ${formatUnitsStr(back, 8)} HBAR`,
  );

  const vault = process.env.VAULT_ADDRESS;
  if (vault) {
    const v = await readVault(client, vault as Address, { nowSec: now });
    console.log(
      `vault ${v.address}: hbar=${formatUnitsStr(v.hbar, 8)} usdc=${formatUnitsStr(v.usdc, 6)} usedToday=${v.usedToday} pending=${v.pending.length}`,
    );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
