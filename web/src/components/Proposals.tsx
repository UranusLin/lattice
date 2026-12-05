"use client";
import { approveDigest } from "../ui/digest";
import { formatDuration, formatUtc } from "../ui/format";
import { tradeAssets, type ApiProposal, type DashboardState } from "../ui/state";
import { Amount } from "./Amount";
import { Hex } from "./Hex";
import { OwnerAction, TWO_KEYS } from "./OwnerAction";
import type { OwnerCtx } from "./owner";

export function Proposals({
  s,
  now,
  o,
}: {
  s: DashboardState | null;
  now: number | null;
  o: OwnerCtx;
}) {
  const pending = s?.vault.pending ?? [];
  return (
    <section className="panel reveal" aria-labelledby="prop-h" style={{ ["--i" as string]: 3 }}>
      <div className="panel__head">
        <h2 id="prop-h">
          <span>03</span>Proposals
        </h2>
        {s && <span className="fine">{s.vault.proposalCount.toString()} ever made</span>}
      </div>
      {!s ? (
        <span className="skeleton" />
      ) : pending.length === 0 ? (
        <div className="empty">
          No pending proposals. When the agent wants to trade more than its limits allow, the trade
          waits here for one hour.
        </div>
      ) : (
        <div className="stack">
          <p className="fine" style={{ margin: 0 }}>
            {TWO_KEYS}
          </p>
          {pending.map((p) => (
            <ProposalCard key={p.id.toString()} p={p} now={now} o={o} paused={s.vault.paused} />
          ))}
        </div>
      )}
    </section>
  );
}

function ProposalCard({
  p,
  now,
  o,
  paused,
}: {
  p: ApiProposal;
  now: number | null;
  o: OwnerCtx;
  paused: boolean;
}) {
  const { sell, buy } = tradeAssets(p.trade);
  const left = now === null ? null : p.expiresAt - now;
  const expired = left !== null && left <= 0;
  const words = (
    <>
      Approve proposal #{p.id.toString()}: the vault sells{" "}
      <Amount base={p.trade.amountIn} asset={sell} full /> for at least{" "}
      <Amount base={p.trade.minOut} asset={buy} full /> on SaucerSwap, outside the agent&apos;s
      limits. The trade must execute before {formatUtc(Number(p.trade.deadline))}.
    </>
  );
  return (
    <article className="prop" aria-label={`Proposal ${p.id}`}>
      <div className="row2" style={{ justifyContent: "space-between" }}>
        <span className="label">Proposal #{p.id.toString()}</span>
        <span
          className="num fine"
          style={expired || (left !== null && left < 300) ? { color: "var(--alarm)" } : undefined}
        >
          {left === null ? "" : expired ? "expired" : `expires in ${formatDuration(left)}`}
        </span>
      </div>
      <div className="prop__trade">
        <Amount base={p.trade.amountIn} asset={sell} /> → ≥{" "}
        <Amount base={p.trade.minOut} asset={buy} />
      </div>
      <div className="fine">
        Decision record <Hex value={p.recordHash} label="record hash" />
      </div>
      <div className="prop__actions" style={{ display: "grid", gap: 10 }}>
        <OwnerAction
          o={o}
          label="Approve"
          summary={words}
          digest={{
            read: { functionName: "approveDigest", args: [p.id] },
            // The trade shown on this card, not whatever the vault holds: they must agree.
            expected: (ctx) => approveDigest(ctx, p.id, p.trade),
          }}
          call={(sig) => ({ functionName: "approve", args: [p.id, sig!] })}
          disabled={
            expired
              ? "This proposal has expired."
              : paused
                ? "The vault is paused; unpause it first."
                : null
          }
        />
        <OwnerAction
          o={o}
          label="Reject"
          danger
          summary={
            <>Reject proposal #{p.id.toString()}. No money moves, so only your wallet signs.</>
          }
          call={() => ({ functionName: "reject", args: [p.id] })}
          disabled={expired ? "This proposal has expired." : null}
        />
      </div>
    </article>
  );
}
