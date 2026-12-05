"use client";
import type { PollState } from "../hooks/usePoll";
import type { AgentKeyState } from "../hooks/useAgentKey";
import type { DecisionLog } from "../hooks/useDecisionLog";
import { hashscan } from "../lib/chain/hedera";
import { LogList } from "./DecisionLog";
import { Seal } from "./Seal";

export function KeySource({ k }: { k: AgentKeyState }) {
  if (k.loading) return <Seal state="running" label="Finding the agent's key…" size={14} />;
  if (!k.key)
    return <Seal state="failed" label="No agent key: signatures cannot be checked" size={14} />;
  return k.key.source === "ens" ? (
    <span className="fine">
      <span
        className="tag"
        style={{ marginLeft: 0, color: "var(--accent)", borderColor: "rgba(255,176,46,.5)" }}
      >
        key from ENS
      </span>
    </span>
  ) : (
    <span className="fine" title={k.key.note}>
      <span className="tag" style={{ marginLeft: 0 }}>
        key from this site ({k.key.note ?? "ENS not resolved"})
      </span>
    </span>
  );
}

export function LogPanel({
  log,
  k,
  topicId,
}: {
  log: PollState<DecisionLog>;
  k: AgentKeyState;
  topicId: string | null;
}) {
  const d = log.data;
  return (
    <section className="panel reveal" aria-labelledby="log-h" style={{ ["--i" as string]: 3 }}>
      <div className="panel__head">
        <h2 id="log-h">
          <span>02</span>Decision log
        </h2>
        <div className="row2" style={{ gap: 14 }}>
          <KeySource k={k} />
          {topicId && (
            <a className="ext fine" href={hashscan.topic(topicId)} target="_blank" rel="noreferrer">
              HCS topic {topicId}
            </a>
          )}
        </div>
      </div>
      <p className="fine" style={{ margin: "-6px 0 16px", maxWidth: "70ch" }}>
        Read from the Hedera mirror node and checked in this browser: each record&apos;s ML-DSA-65
        signature against the agent&apos;s public key, and each record&apos;s link to the one before
        it. Open a row to see the exact signed bytes.
        {k.key?.source === "site"
          ? " The key is served by this site, not read from ENS; the Verify page checks against the key on the name once it is published."
          : ""}
      </p>
      {!topicId ? (
        <div className="empty">No HCS topic is configured, so there is no log to show.</div>
      ) : log.error && !d ? (
        <div className="errorbox" role="alert">
          The log could not be read from the mirror node: {log.error}
        </div>
      ) : !d ? (
        <div className="stack" aria-busy="true">
          <span className="loading">
            {k.loading ? "Finding the agent's public key…" : "Reading and verifying records…"}
          </span>
        </div>
      ) : d.rows.length === 0 ? (
        <div className="empty">The agent has not written any records yet.</div>
      ) : (
        <>
          {log.error && (
            <div className="notice notice--alarm" style={{ marginBottom: 12 }}>
              Refresh failed ({log.error}); showing the last read.
            </div>
          )}
          <LogList rows={d.rows} topicId={topicId} />
          {d.stats.windowStart && (
            <p className="fine" style={{ marginTop: 12 }}>
              Showing the latest records only. The oldest one shown is not linked to its predecessor
              here; the Verify page checks the whole chain.
            </p>
          )}
        </>
      )}
    </section>
  );
}
