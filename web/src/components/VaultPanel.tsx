import type { Address } from "viem";
import { hashscan } from "../lib/chain/hedera";
import { bpsToPercent, formatDuration, formatUtc, usageBps, valueSplit } from "../ui/format";
import type { DashboardState } from "../ui/state";
import { Amount } from "./Amount";
import { Hex } from "./Hex";

export function VaultPanel({
  s,
  error,
  now,
  owner,
}: {
  s: DashboardState | null;
  error: string | null;
  now: number | null;
  owner: Address | null;
}) {
  return (
    <section className="panel reveal" aria-labelledby="vault-h" style={{ ["--i" as string]: 2 }}>
      <div className="panel__head">
        <h2 id="vault-h">
          <span>01</span>Vault
        </h2>
        {s && (
          <a
            className="ext fine"
            href={hashscan.contract(s.vault.address)}
            target="_blank"
            rel="noreferrer"
          >
            {s.vault.address.slice(0, 10)}… on HashScan
          </a>
        )}
      </div>
      {error && (
        <div className="errorbox" role="alert" style={{ marginBottom: 16 }}>
          {error}
          {s ? " Showing the last values read." : ""}
        </div>
      )}
      {!s ? (
        !error && (
          <div className="vault" aria-busy="true">
            <div className="vault__bal">
              <span className="skeleton" style={{ height: 34, width: "70%" }} />
              <span className="skeleton" style={{ height: 34, width: "60%" }} />
              <span className="skeleton" style={{ width: "100%" }} />
            </div>
            <div className="vault__policy">
              <span className="skeleton" />
              <span className="skeleton" />
              <span className="skeleton" />
            </div>
          </div>
        )
      ) : (
        <VaultBody s={s} now={now} owner={owner} />
      )}
    </section>
  );
}

function VaultBody({
  s,
  now,
  owner,
}: {
  s: DashboardState;
  now: number | null;
  owner: Address | null;
}) {
  const v = s.vault;
  const split = valueSplit(v.hbar, v.usdc, s.pool.usdcPerHbar);
  const used = usageBps(v.usedToday, v.policy.dailyLimit);
  const remaining = v.policy.dailyLimit > v.usedToday ? v.policy.dailyLimit - v.usedToday : 0n;
  const readyAt = v.lastRebalanceAt === 0 ? 0 : v.lastRebalanceAt + v.policy.cooldown;
  const cooling = now !== null && readyAt > now;
  const expiresIn = now !== null ? v.agentExpiry - now : null;
  return (
    <>
      {v.paused && (
        <div className="paused" role="status" style={{ marginBottom: 18 }}>
          <strong>Paused.</strong> The agent cannot trade or propose, and proposals cannot be
          approved, until the owner unpauses with a post-quantum signature.
        </div>
      )}
      <div className="vault">
        <div className="vault__bal">
          <div className="bal">
            <span className="label">HBAR</span>
            <span className="bal__v">
              <Amount base={v.hbar} asset="HBAR" unit={false} />
              <small>HBAR</small>
            </span>
          </div>
          <div className="bal">
            <span className="label">USDC</span>
            <span className="bal__v">
              <Amount base={v.usdc} asset="USDC" unit={false} />
              <small>USDC</small>
            </span>
          </div>
          <div className="split">
            <span className="label">Value split at pool price</span>
            {split.hbarBps === null ? (
              <span className="fine">No pool quote right now, so the split is unknown.</span>
            ) : (
              <>
                <div
                  className="split__bar"
                  role="img"
                  aria-label={`HBAR ${bpsToPercent(split.hbarBps)} of value, USDC ${bpsToPercent(10000 - split.hbarBps)}`}
                >
                  <span style={{ width: `${split.hbarBps / 100}%` }} />
                </div>
                <div className="split__legend">
                  <span>
                    HBAR <span className="num">{bpsToPercent(split.hbarBps, 1)}</span>
                  </span>
                  <span>
                    total <Amount base={split.totalInUsdc} asset="USDC" />
                  </span>
                  <span>
                    USDC <span className="num">{bpsToPercent(10000 - split.hbarBps, 1)}</span>
                  </span>
                </div>
              </>
            )}
          </div>
        </div>
        <div className="vault__policy">
          <div className="meter">
            <div className="meter__row">
              <span className="label">Daily limit</span>
              <span>
                <Amount base={v.usedToday} asset="HBAR" unit={false} /> /{" "}
                <Amount base={v.policy.dailyLimit} asset="HBAR" />
              </span>
            </div>
            <div
              className="meter__track"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={used / 100}
              aria-label="Daily limit used"
            >
              <span
                className={`meter__fill${used >= 9000 ? " meter__fill--hot" : ""}`}
                style={{ width: `${used / 100}%` }}
              />
            </div>
            <div className="meter__row fine">
              <span>{bpsToPercent(used, 1)} used today (UTC day)</span>
              <span>
                <Amount base={remaining} asset="HBAR" /> left
              </span>
            </div>
          </div>
          <dl className="kv">
            <dt>Max per trade</dt>
            <dd>
              <Amount base={v.policy.maxPerTrade} asset="HBAR" />
            </dd>
            <dt>Cooldown</dt>
            <dd>
              <span className="num">{formatDuration(v.policy.cooldown)}</span>
              {cooling && now !== null ? (
                <span className="fine"> · ready in {formatDuration(readyAt - now)}</span>
              ) : null}
            </dd>
            <dt>Max slippage</dt>
            <dd>
              <span className="num">{bpsToPercent(v.policy.maxSlippageBps)}</span>
              <span className="fine"> advisory</span>
            </dd>
            <dt>Agent</dt>
            <dd>
              <Hex value={v.agent} label="agent address" />
            </dd>
            <dt>Agent expires</dt>
            <dd>
              <span className="num" title={formatUtc(v.agentExpiry, true)}>
                {expiresIn === null
                  ? formatUtc(v.agentExpiry, true)
                  : expiresIn <= 0
                    ? "expired"
                    : `in ${formatDuration(expiresIn)}`}
              </span>
            </dd>
            <dt>Owner</dt>
            <dd>
              {owner ? (
                <Hex value={owner} label="owner address" />
              ) : (
                <span className="fine">reading…</span>
              )}
            </dd>
            <dt>State</dt>
            <dd>{v.paused ? <span style={{ color: "var(--alarm)" }}>paused</span> : "active"}</dd>
          </dl>
        </div>
      </div>
      <p className="fine" style={{ margin: "18px 0 0" }}>
        Limits are in HBAR value and enforced by the vault contract. Trades above them are only
        proposed, and run after the owner approves.
      </p>
    </>
  );
}
