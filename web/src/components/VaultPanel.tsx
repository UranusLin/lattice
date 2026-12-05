import type { Address } from "viem";
import { hashscan } from "../lib/chain/hedera";
import type { Sourced } from "../ui/config";
import {
  bpsToPercent,
  formatDuration,
  formatUtc,
  shortHex,
  usageBps,
  valueSplit,
} from "../ui/format";
import type { DashboardState, TokenCaps } from "../ui/state";
import { Amount } from "./Amount";
import { Hex } from "./Hex";
import { SourceTag } from "./SourceTag";

export function VaultPanel({
  s,
  error,
  now,
  owner,
  vault,
  vaultMismatch,
  loading,
}: {
  s: DashboardState | null;
  error: string | null;
  now: number | null;
  owner: Address | null;
  /** The vault this page is about, and where that came from. */
  vault: Sourced<Address> | null;
  /** The server's state is for a different vault than `vault`. */
  vaultMismatch: boolean;
  /** Still resolving the agent's name. */
  loading: boolean;
}) {
  return (
    <section className="panel reveal" aria-labelledby="vault-h" style={{ ["--i" as string]: 2 }}>
      <div className="panel__head">
        <h2 id="vault-h">
          <span>01</span>Vault
        </h2>
        <span className="sources">
          {!loading && <SourceTag what="vault" s={vault} />}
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
        </span>
      </div>
      {vaultMismatch && vault && s && (
        <div className="notice notice--alarm" role="status" style={{ marginBottom: 16 }}>
          This site&apos;s server reads vault {shortHex(s.vault.address)}, but the agent&apos;s name
          publishes vault {shortHex(vault.value)}. The balances, limits and proposals below are for{" "}
          {shortHex(s.vault.address)}; owner actions are off.
        </div>
      )}
      {!loading && !vault && (
        <div className="notice" style={{ marginBottom: 16 }}>
          The name publishes no agent-vault record and no site vault is configured.
        </div>
      )}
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
              <span className="label">HBAR daily limit</span>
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
          {v.usdcConfig && <TokenCapsView c={v.usdcConfig} />}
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
        The vault contract enforces these limits. HBAR sales are limited in HBAR. USDC sales are
        limited both in USDC and in the HBAR they return. Larger trades are only proposed, and run
        after the owner approves them.
      </p>
    </>
  );
}

/** The agent's USDC caps, in USDC (vault tokenConfig + tokenUsedToday). */
function TokenCapsView({ c }: { c: TokenCaps }) {
  if (!c.allowed) {
    return <div className="fine">USDC is not allowed for the agent to trade.</div>;
  }
  const used = usageBps(c.usedToday, c.dailyInLimit);
  const left = c.dailyInLimit > c.usedToday ? c.dailyInLimit - c.usedToday : 0n;
  return (
    <div className="meter">
      <div className="meter__row">
        <span className="label">USDC sold today</span>
        <span>
          <Amount base={c.usedToday} asset="USDC" unit={false} /> /{" "}
          <Amount base={c.dailyInLimit} asset="USDC" />
        </span>
      </div>
      <div
        className="meter__track"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used / 100}
        aria-label="USDC daily limit used"
      >
        <span
          className={`meter__fill${used >= 9000 ? " meter__fill--hot" : ""}`}
          style={{ width: `${used / 100}%` }}
        />
      </div>
      <div className="meter__row fine">
        <span>
          max <Amount base={c.maxInPerTrade} asset="USDC" /> per trade · pool fee {c.fee}
        </span>
        <span>
          <Amount base={left} asset="USDC" /> left
        </span>
      </div>
    </div>
  );
}
