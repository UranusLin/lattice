"use client";
import { useState } from "react";
import { setPolicyDigest, unpauseDigest } from "../ui/digest";
import { describeError } from "../ui/errors";
import { formatUnits, parseAmount } from "../ui/format";
import type { DashboardState } from "../ui/state";
import { Amount } from "./Amount";
import { OwnerAction } from "./OwnerAction";
import type { OwnerCtx } from "./owner";

type Policy = DashboardState["vault"]["policy"];

/** Pause (wallet only), unpause and set policy (wallet + ML-DSA). */
export function OwnerControls({ s, o }: { s: DashboardState | null; o: OwnerCtx }) {
  if (!s) return null;
  const paused = s.vault.paused;
  return (
    <details className="disclose">
      <summary>
        <span className="label">Owner controls</span>
      </summary>
      <div className="disclose__body">
        <div className="stack">
          <div className="label">{paused ? "Unpause" : "Pause"}</div>
          {paused ? (
            <OwnerAction
              o={o}
              label="Unpause"
              summary="Unpause the vault. The agent can trade and propose again within its limits."
              digest={{
                read: { functionName: "unpauseDigest", args: [] },
                expected: (ctx) => unpauseDigest(ctx),
              }}
              call={(sig) => ({ functionName: "unpause", args: [sig!] })}
            />
          ) : (
            <OwnerAction
              o={o}
              label="Pause"
              danger
              summary="Pause the vault now. The agent stops trading and proposals cannot be approved. Pausing moves no money, so only your wallet signs; unpausing will need your post-quantum key."
              call={() => ({ functionName: "pause", args: [] })}
            />
          )}
        </div>
        <PolicyForm current={s.vault.policy} o={o} />
      </div>
    </details>
  );
}

function PolicyForm({ current, o }: { current: Policy; o: OwnerCtx }) {
  const [maxPerTrade, setMax] = useState(formatUnits(current.maxPerTrade, 8, { group: false }));
  const [daily, setDaily] = useState(formatUnits(current.dailyLimit, 8, { group: false }));
  const [slip, setSlip] = useState(String(current.maxSlippageBps));
  const [cool, setCool] = useState(String(current.cooldown));
  let policy: Policy | null = null;
  let err: string | null = null;
  try {
    const bps = Number(slip);
    const cd = Number(cool);
    if (!Number.isInteger(bps) || bps < 0 || bps > 10000)
      throw new Error("Slippage must be a whole number of basis points, 0 to 10,000.");
    if (!Number.isInteger(cd) || cd < 0 || cd > 2 ** 32 - 1)
      throw new Error("Cooldown must be a whole number of seconds.");
    policy = {
      maxPerTrade: parseAmount(maxPerTrade, 8),
      dailyLimit: parseAmount(daily, 8),
      maxSlippageBps: bps,
      cooldown: cd,
    };
    if (policy.maxPerTrade > policy.dailyLimit)
      throw new Error("Max per trade cannot exceed the daily limit.");
  } catch (e) {
    policy = null;
    err = describeError(e);
  }
  return (
    <div className="stack">
      <div className="label">Policy</div>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
        <label className="field">
          <span className="fine">Max per trade (HBAR)</span>
          <input
            className="input mono"
            inputMode="decimal"
            value={maxPerTrade}
            onChange={(e) => setMax(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="fine">Daily limit (HBAR)</span>
          <input
            className="input mono"
            inputMode="decimal"
            value={daily}
            onChange={(e) => setDaily(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="fine">Max slippage (bps)</span>
          <input
            className="input mono"
            inputMode="numeric"
            value={slip}
            onChange={(e) => setSlip(e.target.value)}
          />
        </label>
        <label className="field">
          <span className="fine">Cooldown (seconds)</span>
          <input
            className="input mono"
            inputMode="numeric"
            value={cool}
            onChange={(e) => setCool(e.target.value)}
          />
        </label>
      </div>
      {err && (
        <span className="fine" style={{ color: "var(--alarm)" }}>
          {err}
        </span>
      )}
      {policy && (
        <OwnerAction
          o={o}
          label="Set policy"
          summary={
            <>
              Set the agent&apos;s limits to <Amount base={policy.maxPerTrade} asset="HBAR" full />{" "}
              per trade and <Amount base={policy.dailyLimit} asset="HBAR" full /> per day, slippage{" "}
              {policy.maxSlippageBps} bps, cooldown {policy.cooldown} s.
            </>
          }
          digest={{
            read: { functionName: "setPolicyDigest", args: [policy] },
            expected: (ctx) => setPolicyDigest(ctx, policy!),
          }}
          call={(sig) => ({ functionName: "setPolicy", args: [policy!, sig!] })}
        />
      )}
    </div>
  );
}
