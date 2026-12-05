import type { DashboardState } from "../ui/state";
import { formatAge, formatUnits, fractionToPercent } from "../ui/format";

export function MarketStrip({ s, now }: { s: DashboardState | null; now: number | null }) {
  const m = s?.market;
  const age = m && now ? Math.max(0, now - m.updatedAt) : m?.ageSec;
  return (
    <section className="strip reveal" aria-label="Market" style={{ ["--i" as string]: 1 }}>
      <div>
        <span className="label">Chainlink HBAR/USD</span>
        {m ? (
          <span className="num" title={`answer ${m.answer} at ${m.decimals} decimals`}>
            ${formatUnits(m.answer, m.decimals, { maxFraction: 5 })}
          </span>
        ) : (
          <span className="skeleton" style={{ width: 90 }} />
        )}
      </div>
      <div>
        <span className="label">Updated</span>
        {m ? (
          <span className="num" style={m.stale ? { color: "var(--alarm)" } : undefined}>
            {age !== undefined ? formatAge(age) : "?"}
            {m.stale ? " (stale)" : ""}
          </span>
        ) : (
          <span className="skeleton" style={{ width: 70 }} />
        )}
      </div>
      <div>
        <span className="label">Volatility / round</span>
        {m ? (
          <span className="num">{fractionToPercent(m.volatility, 3)}</span>
        ) : (
          <span className="skeleton" style={{ width: 60 }} />
        )}
      </div>
      <div>
        <span className="label">Trend, {m ? m.rounds.length : 12} rounds</span>
        {m ? (
          <span className="num">{fractionToPercent(m.trend, 2, true)}</span>
        ) : (
          <span className="skeleton" style={{ width: 60 }} />
        )}
      </div>
      <div className="strip__note">
        The oracle is the agent&apos;s signal only. Trades execute on the SaucerSwap testnet pool,
        whose price is unrelated to the real market
        {s?.pool.usdcPerHbar ? (
          <>
            {" "}
            (pool now:{" "}
            <span className="num">
              {formatUnits(s.pool.usdcPerHbar, 6, { maxFraction: 4 })}
            </span>{" "}
            USDC per HBAR)
          </>
        ) : null}
        .
      </div>
    </section>
  );
}
