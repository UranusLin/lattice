"use client";
import { useState, type ReactNode } from "react";
import type { Hex } from "viem";
import {
  PLAIN_CALL_GAS,
  PQ_CALL_GAS,
  readCheckedDigest,
  sendVaultCall,
  signDigest,
  type DigestRead,
  type VaultWrite,
} from "../lib/browser/pq-action";
import { hashscan } from "../lib/chain/hedera";
import { describeError } from "../ui/errors";
import type { DigestContext } from "../ui/digest";
import { formatInt, shortHex } from "../ui/format";
import { Hex as HexView } from "./Hex";
import { gateFor, type OwnerCtx } from "./owner";
import { Seal, type SealState } from "./Seal";

type Phase =
  | { k: "idle" }
  | { k: "reading" }
  | { k: "review"; digest: Hex | null; nonce?: bigint }
  | { k: "working"; step: number; digest: Hex | null; hash?: Hex; note?: string }
  | { k: "done"; hash: Hex }
  | { k: "error"; message: string; hash?: Hex; atStep?: number };

const PQ_STEPS = [
  "Re-read the digest and check it against the action shown",
  "Sign it with your ML-DSA key (checked here first)",
  "Simulate the call",
  "Confirm in your wallet",
  "Wait for Hedera to confirm",
];
const PLAIN_STEPS = ["Simulate the call", "Confirm in your wallet", "Wait for Hedera to confirm"];

export const TWO_KEYS =
  "This needs two keys: your wallet signs the Hedera transaction (ECDSA), and your post-quantum key signs the vault's digest (ML-DSA), which the vault checks on-chain.";

/** A PQ action's digest: how the vault computes it, and how this page rebuilds it from what it shows. */
export type DigestSpec = { read: DigestRead; expected: (ctx: DigestContext) => Hex };

/**
 * One owner action. With `digest`, the flow reads the vault's digest, rebuilds it in the browser from
 * the values shown (refusing to sign if they differ), signs it with the ML-DSA key and sends
 * `call(sig)` with 2.2M gas. Without, it only sends `call()` from the wallet.
 */
export function OwnerAction({
  o,
  label,
  danger,
  summary,
  digest,
  call,
  disabled,
  onDone,
}: {
  o: OwnerCtx;
  label: string;
  danger?: boolean;
  /** Plain words: what this does. Shown on review. */
  summary: ReactNode;
  digest?: DigestSpec;
  call: (sig: Hex | null) => VaultWrite;
  disabled?: string | null;
  onDone?: () => void;
}) {
  const [p, setP] = useState<Phase>({ k: "idle" });
  const needsPq = !!digest;
  const gate = gateFor(o, needsPq);
  const steps = needsPq ? PQ_STEPS : PLAIN_STEPS;

  const start = async () => {
    if (!needsPq) {
      setP({ k: "review", digest: null });
      return;
    }
    setP({ k: "reading" });
    try {
      const { digest: d, nonce } = await readCheckedDigest(
        o.vault!,
        digest!.read,
        digest!.expected,
      );
      setP({ k: "review", digest: d, nonce });
    } catch (e) {
      setP({
        k: "error",
        message:
          e instanceof Error && e.name === "DigestMismatchError"
            ? e.message
            : `Could not read the digest: ${describeError(e)}`,
      });
    }
  };

  const go = async (shown: Hex | null) => {
    const key = o.key.unlocked;
    const account = o.wallet.account;
    const provider = o.wallet.provider;
    if (!o.vault || !account || !provider || (needsPq && !key)) return;
    // PQ steps: 0 re-read, 1 sign, 2 simulate, 3 wallet, 4 confirm. Plain: 0 simulate, 1 wallet, 2 confirm.
    const sim = needsPq ? 2 : 0;
    let step = 0;
    let hash: Hex | undefined;
    const at = (n: number, extra: { hash?: Hex } = {}) => {
      step = n;
      setP({ k: "working", step: n, digest: shown, ...extra });
    };
    try {
      let sig: Hex | null = null;
      if (needsPq) {
        at(0);
        const { digest: fresh, nonce } = await readCheckedDigest(
          o.vault,
          digest!.read,
          digest!.expected,
        );
        if (shown && fresh.toLowerCase() !== shown.toLowerCase()) {
          // Another owner action moved the nonce: show the new digest and ask again.
          setP({ k: "review", digest: fresh, nonce });
          return;
        }
        at(1);
        await new Promise((r) => setTimeout(r, 20)); // let the step paint before the synchronous signature
        sig = signDigest(key!, fresh);
      }
      at(sim);
      const res = await sendVaultCall({
        provider,
        account,
        vault: o.vault,
        call: call(sig),
        gas: needsPq ? PQ_CALL_GAS : PLAIN_CALL_GAS,
        onSimulated: () => at(sim + 1),
        onSent: (h) => {
          hash = h;
          at(sim + 2, { hash: h });
        },
      });
      if (res.status === "reverted") {
        setP({
          k: "error",
          message: res.reason ?? "The transaction reverted.",
          hash: res.hash,
          atStep: sim + 2,
        });
      } else {
        setP({ k: "done", hash: res.hash });
        o.refresh();
        onDone?.();
      }
    } catch (e) {
      setP({ k: "error", message: describeError(e), hash, atStep: step });
    }
  };

  const block = disabled ?? gate;

  if (p.k === "idle" || p.k === "reading") {
    return (
      <div className="stack">
        <div className="row2">
          <button
            type="button"
            className={`btn btn--sm${danger ? " btn--danger" : needsPq ? " btn--primary" : ""}`}
            onClick={start}
            disabled={!!block || p.k === "reading"}
          >
            {p.k === "reading" ? "Reading…" : label}
          </button>
        </div>
        {block && <span className="fine">{block}</span>}
      </div>
    );
  }

  if (p.k === "review") {
    return (
      <div className="stack" role="group" aria-label={`Review: ${label}`}>
        <div className="notice notice--accent">{summary}</div>
        {needsPq && (
          <>
            <div className="fine">{TWO_KEYS}</div>
            <div>
              <div className="label" style={{ marginBottom: 4 }}>
                Digest your ML-DSA key will sign
              </div>
              {p.digest && <HexView value={p.digest} full label="digest" />}
              <div className="fine" style={{ marginTop: 4 }}>
                Rebuilt in this browser from the action above, this vault&apos;s address, chain 296
                and its replay nonce{p.nonce !== undefined ? ` (${p.nonce.toString()})` : ""}, and
                checked against the vault&apos;s own digest: they match. Gas limit{" "}
                {formatInt(PQ_CALL_GAS)}.
              </div>
            </div>
          </>
        )}
        <div className="row2">
          <button
            type="button"
            className={`btn btn--sm${danger ? " btn--danger" : " btn--primary"}`}
            onClick={() => go(p.digest)}
            disabled={!!block}
          >
            {needsPq ? "Sign and send" : "Send"}
          </button>
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => setP({ k: "idle" })}
          >
            Cancel
          </button>
        </div>
        {block && <span className="fine">{block}</span>}
      </div>
    );
  }

  const current = p.k === "working" ? p.step : p.k === "done" ? steps.length : (p.atStep ?? 0);
  const hash = p.hash;
  return (
    <div className="stack" aria-live="polite">
      <ol className="steps">
        {steps.map((s, i) => {
          const st: SealState =
            i < current
              ? "verified"
              : i === current
                ? p.k === "error"
                  ? "failed"
                  : p.k === "done"
                    ? "verified"
                    : "running"
                : "pending";
          return (
            <li key={s}>
              <Seal state={st} hideLabel size={12} label={`${s}: ${st}`} />
              <div>{s}</div>
            </li>
          );
        })}
      </ol>
      {p.k === "error" && (
        <div className="errorbox" role="alert">
          {p.message}
        </div>
      )}
      {p.k === "done" && <div className="notice notice--accent">Done. The vault accepted it.</div>}
      {hash && (
        <a className="ext fine" href={hashscan.tx(hash)} target="_blank" rel="noreferrer">
          Transaction {shortHex(hash)} on HashScan
        </a>
      )}
      {(p.k === "done" || p.k === "error") && (
        <div className="row2">
          <button
            type="button"
            className="btn btn--sm btn--ghost"
            onClick={() => setP({ k: "idle" })}
          >
            {p.k === "done" ? "Close" : "Start over"}
          </button>
        </div>
      )}
    </div>
  );
}
