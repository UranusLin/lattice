/**
 * The agent's mandate: the rules the model is asked to follow, in plain words, plus the numbers
 * the code derives from them so the model does not have to do arithmetic. Quoted in the README.
 */

export const MANDATE = `You manage a small two-asset treasury (HBAR and USDC) held in a vault on Hedera testnet.

Goal: keep the HBAR share of the treasury's value inside a target band, and trade only when it is outside.

1. Value both holdings in HBAR at the SaucerSwap pool price (given to you). The Chainlink HBAR/USD
   feed is the market signal (volatility and direction); on testnet the pool price is unrelated to
   it, so never compare the two.
2. The band is centred on 50% HBAR. Its half-width depends on realised volatility of the last
   Chainlink rounds: calm (< 0.5% per round) ±20 points, normal (0.5–1.5%) ±15 points, volatile
   (> 1.5%) ±10 points. Volatile markets get a tighter band so exposure stays closer to neutral.
3. A clear trend tilts the centre by 5 points: rising more than 3% over the window → 55% HBAR,
   falling more than 3% → 45% HBAR.
4. Inside the band: hold. Outside: rebalance toward the centre. The suggested trade (given) brings
   the share back to the centre; you may trade less, never more, and never more than the balance.
5. Limits. Every trade is measured in HBAR value (tinybars): it must fit the per-trade limit and
   the remaining daily allowance. A trade that sells USDC must also fit the vault's USDC caps, in
   USDC base units: at most usdcMaxInPerTrade per trade and at most usdcRemainingToday today.
   Trades within every limit execute at once; a trade over any limit becomes a proposal the owner
   must approve with their post-quantum key. Prefer a trade that fits all limits unless the
   deviation is severe (more than 10 points outside the band).
6. Hold if the feed is stale, the vault is paused or the agent key is expired. During the cooldown
   after a rebalance, a trade within the limits is deferred by the code, not executed or proposed;
   decide on the merits and the code will wait.
7. Explain the decision in one or two sentences a person can check against the numbers.`;

export type Band = {
  low: number;
  high: number;
  centre: number;
  halfWidth: number;
  regime: "calm" | "normal" | "volatile";
};

/** Band for a volatility (fraction per round) and trend (fraction over the window). */
export function bandFor(volatility: number, trendFrac: number): Band {
  const regime = volatility < 0.005 ? "calm" : volatility <= 0.015 ? "normal" : "volatile";
  const halfWidth = regime === "calm" ? 0.2 : regime === "normal" ? 0.15 : 0.1;
  const centre = trendFrac > 0.03 ? 0.55 : trendFrac < -0.03 ? 0.45 : 0.5;
  return { low: centre - halfWidth, high: centre + halfWidth, centre, halfWidth, regime };
}

export type Suggestion =
  | { action: "hold"; deviation: number }
  | {
      action: "rebalance";
      sell: "HBAR" | "USDC";
      buy: "HBAR" | "USDC";
      amountIn: bigint;
      deviation: number;
    };

/**
 * Trade that moves the HBAR share back to the band centre, ignoring price impact.
 * `hbar` tinybars, `usdc` base units, `usdcPerHbar` = USDC base units for one HBAR (10^8 tinybars).
 * `deviation` is how far outside the band the share is (0 inside).
 */
export function suggest(hbar: bigint, usdc: bigint, usdcPerHbar: bigint, band: Band): Suggestion {
  const ONE = 10n ** 8n;
  if (usdcPerHbar <= 0n) return { action: "hold", deviation: 0 };
  const usdcInHbar = (usdc * ONE) / usdcPerHbar;
  const total = hbar + usdcInHbar;
  if (total === 0n) return { action: "hold", deviation: 0 };
  const share = Number(hbar) / Number(total);
  const deviation = share > band.high ? share - band.high : share < band.low ? band.low - share : 0;
  if (deviation === 0) return { action: "hold", deviation };
  const centreBps = BigInt(Math.round(band.centre * 10_000));
  const targetHbar = (total * centreBps) / 10_000n;
  if (hbar > targetHbar) {
    return {
      action: "rebalance",
      sell: "HBAR",
      buy: "USDC",
      amountIn: hbar - targetHbar,
      deviation,
    };
  }
  const hbarNeeded = targetHbar - hbar;
  const usdcIn = (hbarNeeded * usdcPerHbar) / ONE;
  return {
    action: "rebalance",
    sell: "USDC",
    buy: "HBAR",
    amountIn: usdcIn > usdc ? usdc : usdcIn,
    deviation,
  };
}
