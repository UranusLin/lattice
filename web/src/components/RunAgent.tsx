"use client";
import { useEffect, useState } from "react";
import { hashscan } from "../lib/chain/hedera";
import { formatDuration, shortHex } from "../ui/format";
import { interpretTick, type TickView } from "../ui/tick";

export function RunAgent({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<TickView | null>(null);
  const [until, setUntil] = useState<number | null>(null);
  const [left, setLeft] = useState(0);

  useEffect(() => {
    if (until === null) return;
    const tick = () => {
      const l = Math.max(0, Math.ceil((until - Date.now()) / 1000));
      setLeft(l);
      if (l === 0) setUntil(null);
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [until]);

  const run = async () => {
    setBusy(true);
    setView(null);
    try {
      const res = await fetch("/api/tick", { method: "POST" });
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        // non-JSON error page
      }
      const v = interpretTick(res.status, body, res.headers.get("retry-after"));
      setView(v);
      if (v.kind === "rate-limited") setUntil(Date.now() + v.retryAfter * 1000);
      if (v.kind === "done") onDone();
    } catch (e) {
      setView({
        kind: "error",
        title: "Could not reach the agent.",
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      setBusy(false);
    }
  };

  const waiting = until !== null && left > 0;
  return (
    <section className="panel reveal" aria-labelledby="run-h" style={{ ["--i" as string]: 4 }}>
      <div className="panel__head">
        <h2 id="run-h">
          <span>04</span>Run the agent
        </h2>
      </div>
      <div className="stack">
        <p className="fine" style={{ margin: 0 }}>
          One run reads the oracle and the vault, asks the model for a decision, signs it, writes it
          to HCS, then acts within the limits. It takes up to a minute. Anyone can trigger one run
          per 10 minutes.
        </p>
        <div className="row2">
          <button
            type="button"
            className="btn btn--primary"
            onClick={run}
            disabled={busy || waiting}
            aria-describedby="run-status"
          >
            {busy
              ? "Running…"
              : waiting
                ? `Available in ${formatDuration(left)}`
                : "Run the agent now"}
          </button>
        </div>
        <div id="run-status" aria-live="polite">
          {view && <TickResult v={view} />}
        </div>
      </div>
    </section>
  );
}

function TickResult({ v }: { v: TickView }) {
  if (v.kind === "error") {
    return (
      <div className="errorbox" role="alert">
        {v.title}
        {v.message ? (
          <div className="mono" style={{ marginTop: 6 }}>
            {v.message}
          </div>
        ) : null}
      </div>
    );
  }
  if (v.kind !== "done")
    return (
      <div className="notice">
        {v.title}
        {v.kind === "busy" ? ` ${v.message}` : ""}
      </div>
    );
  return (
    <div className="notice notice--accent stack" style={{ gap: 6 }}>
      <strong>{v.title}</strong>
      {v.rationale && <span>{v.rationale}</span>}
      {v.reason && v.reason !== v.rationale && <span className="fine">{v.reason}</span>}
      <span className="fine">
        Decision record seq {v.decisionSeq ?? "?"} (HCS #{v.hcsSeq ?? "?"})
        {v.proposalId ? `, proposal #${v.proposalId}` : ""}.{" "}
        {v.tx && (
          <a className="ext" href={hashscan.tx(v.tx)} target="_blank" rel="noreferrer">
            {shortHex(v.tx)}
          </a>
        )}
      </span>
    </div>
  );
}
