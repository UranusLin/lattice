"use client";
import { useState, type ReactNode } from "react";
import { hashscan } from "../lib/chain/hedera";
import { canonicalRecord } from "../lib/records";
import { formatUtc, shortHex } from "../ui/format";
import { ACTION_LABEL, type CheckedEntry, type LinkState, type LogRow } from "../ui/log";
import { Amount } from "./Amount";
import { Hex } from "./Hex";
import { Seal, type SealState } from "./Seal";

const LINK_TEXT: Record<LinkState, string> = {
  intact: "chain intact",
  broken: "chain broken",
  "window-start": "chain not checked (window start)",
  unchecked: "chain not checked",
};

export function linkSeal(l: LinkState): SealState {
  return l === "intact" ? "verified" : l === "broken" ? "failed" : "unverified";
}

function RowSummary({ row }: { row: LogRow }) {
  if (row.sell && row.buyAsset) {
    return (
      <div className="row__trade">
        Sell <Amount base={row.sell.base} asset={row.sell.asset} /> for{" "}
        {row.expectedOut ? (
          <Amount base={row.expectedOut.base} asset={row.expectedOut.asset} />
        ) : (
          row.buyAsset
        )}
        {row.expectedOut ? <span className="fine"> expected</span> : null}
      </div>
    );
  }
  return null;
}

export function LogRowView({
  row,
  topicId,
  extra,
}: {
  row: LogRow;
  topicId: string;
  /** Extra detail (the verify page puts the on-chain match here). */
  extra?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const id = `row-${row.key}`;
  const text =
    row.rationale ??
    row.reason ??
    (row.action === "unreadable" ? "This message could not be decoded." : "");
  return (
    <li className={`row${row.sig === "failed" ? " row--failed-sig" : ""}`} data-open={open}>
      <button
        type="button"
        className="row__sum"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="row__time">
          {row.ts !== null ? formatUtc(row.ts).replace(" UTC", "") : "time unknown"}
          <span>HCS #{row.hcsSeq}</span>
        </span>
        <span className="row__action">
          <span className={`chip chip--${row.action}`}>{ACTION_LABEL[row.action]}</span>
          {row.intended && row.intended !== row.action ? (
            <span className="fine" style={{ display: "block", marginTop: 4 }}>
              was {ACTION_LABEL[row.intended].toLowerCase()}
            </span>
          ) : null}
        </span>
        <span className="row__what">
          <RowSummary row={row} />
          {text ? <span className="row__rationale">{text}</span> : null}
        </span>
        <span className="row__status">
          <Seal
            state={row.sig}
            label={
              row.sig === "verified"
                ? "Signature ok"
                : row.sig === "failed"
                  ? "Bad signature"
                  : "Not checked"
            }
          />
          <Seal
            state={linkSeal(row.link)}
            label={
              row.link === "intact"
                ? "Chain ok"
                : row.link === "broken"
                  ? "Chain broken"
                  : "Chain n/a"
            }
            size={14}
          />
        </span>
        <span className="row__chev" aria-hidden="true">
          ›
        </span>
      </button>
      {open && (
        <div className="row__detail" id={id}>
          <div className="detail__links">
            <a
              className="ext"
              href={hashscan.topicMessage(topicId, row.hcsSeq)}
              target="_blank"
              rel="noreferrer"
            >
              HCS message #{row.hcsSeq}
            </a>
            {row.outcome && (
              <a
                className="ext"
                href={hashscan.topicMessage(topicId, row.outcome.entry.sequenceNumber)}
                target="_blank"
                rel="noreferrer"
              >
                Outcome message #{row.outcome.entry.sequenceNumber}
              </a>
            )}
            {row.tx && (
              <a className="ext" href={hashscan.tx(row.tx)} target="_blank" rel="noreferrer">
                Vault transaction {shortHex(row.tx)}
              </a>
            )}
            {row.confidence && <span className="fine">model confidence {row.confidence}</span>}
            {row.outcomeStatus && <span className="fine">outcome: {row.outcomeStatus}</span>}
          </div>
          {row.reason && row.rationale && <div className="notice">{row.reason}</div>}
          {extra}
          {[row.decision, row.outcome, row.unreadable]
            .filter((x): x is CheckedEntry => !!x)
            .map((c) => (
              <RecordView key={c.entry.sequenceNumber} c={c} />
            ))}
        </div>
      )}
    </li>
  );
}

function RecordView({ c }: { c: CheckedEntry }) {
  const env = c.envelope;
  let canonical = "";
  try {
    canonical = env ? canonicalRecord(env.r) : "";
  } catch (e) {
    canonical = `cannot canonicalize: ${(e as Error).message}`;
  }
  return (
    <div className="rec">
      <div className="rec__head">
        <span className="label">
          {env ? `${env.r.kind} · seq ${env.r.seq}` : "undecodable message"}
        </span>
        <Seal
          state={c.sig}
          label={
            c.sig === "verified"
              ? "ML-DSA signature valid"
              : c.sig === "failed"
                ? "ML-DSA signature invalid"
                : "signature not checked"
          }
          size={14}
        />
        <Seal state={linkSeal(c.link)} label={LINK_TEXT[c.link]} size={14} />
      </div>
      <div className="rec__body">
        {c.linkNote && (
          <div className={c.link === "broken" ? "notice notice--alarm" : "notice"}>
            {c.linkNote}
          </div>
        )}
        {env ? (
          <>
            <dl>
              <dt>Record hash</dt>
              <dd>{c.hash && <Hex value={c.hash} head={10} tail={8} label="record hash" />}</dd>
              <dt>prev</dt>
              <dd>
                <Hex value={env.r.prev} head={10} tail={8} label="previous hash" />
              </dd>
              {env.r.ref && (
                <>
                  <dt>refers to</dt>
                  <dd>
                    <Hex value={env.r.ref} head={10} tail={8} label="decision hash" />
                  </dd>
                </>
              )}
              <dt>Algorithm</dt>
              <dd className="mono">{env.alg}</dd>
              <dt>Signature</dt>
              <dd>
                <Hex value={env.sig} head={18} tail={10} label="signature" />
                <span className="fine">
                  {" "}
                  base64,{" "}
                  {Math.floor((env.sig.length * 3) / 4) -
                    (env.sig.match(/=+$/)?.[0].length ?? 0)}{" "}
                  bytes
                </span>
              </dd>
              <dt>Consensus</dt>
              <dd className="mono">
                {formatUtc(Number(c.entry.consensusTimestamp.split(".")[0]), true)}
              </dd>
            </dl>
            <div>
              <div className="label" style={{ marginBottom: 6 }}>
                Canonical record (the exact bytes hashed and signed)
              </div>
              <pre>{canonical}</pre>
            </div>
          </>
        ) : (
          <div className="notice notice--alarm">{c.entry.error}</div>
        )}
      </div>
    </div>
  );
}

export function LogList({
  rows,
  topicId,
  extra,
}: {
  rows: LogRow[];
  topicId: string;
  extra?: (row: LogRow) => ReactNode;
}) {
  return (
    <div className="log">
      <div className="log__cols" aria-hidden="true">
        <span className="label">Time (UTC)</span>
        <span className="label">Action</span>
        <span className="label">Decision and rationale</span>
        <span className="label">Checks</span>
        <span />
      </div>
      <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {rows.map((r) => (
          <LogRowView key={r.key} row={r} topicId={topicId} extra={extra?.(r)} />
        ))}
      </ul>
    </div>
  );
}
