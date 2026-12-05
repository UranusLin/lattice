"use client";
import type { PollState } from "../hooks/usePoll";
import type { AgentConfigState } from "../hooks/useAgentConfig";
import type { DecisionLog } from "../hooks/useDecisionLog";
import { hashscan } from "../lib/chain/hedera";
import { LogList } from "./DecisionLog";
import { SourceTag } from "./SourceTag";

export function LogPanel({ log, cfg }: { log: PollState<DecisionLog>; cfg: AgentConfigState }) {
  const d = log.data;
  const c = cfg.config;
  const topicId = c?.topicId?.value ?? null;
  return (
    <section className="panel reveal" aria-labelledby="log-h" style={{ ["--i" as string]: 3 }}>
      <div className="panel__head">
        <h2 id="log-h">
          <span>02</span>Decision log
        </h2>
        <div className="row2" style={{ gap: 14 }}>
          {c && (
            <span className="sources">
              <SourceTag what="key" s={c.key} />
              <SourceTag what="topic" s={c.topicId} />
            </span>
          )}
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
        {c?.key?.source === "site"
          ? " The key is served by this site, not read from ENS; the Verify page checks only against the key on the name."
          : ""}
      </p>
      {cfg.loading ? (
        <div className="loading" aria-busy="true">
          Resolving {c?.name ?? "the agent's name"} on ENS…
        </div>
      ) : !topicId ? (
        <div className="empty">
          The name publishes no agent-log record and no site topic is configured, so there is no log
          to show.
        </div>
      ) : log.error && !d ? (
        <div className="errorbox" role="alert">
          The log could not be read from the mirror node: {log.error}
        </div>
      ) : !d ? (
        <div className="stack" aria-busy="true">
          <span className="loading">Reading and verifying records…</span>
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
