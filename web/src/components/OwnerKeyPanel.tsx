"use client";
import { useRef, useState, type ReactNode } from "react";
import { ownerKeyActions } from "../hooks/useOwnerKey";
import { keyFileJson, newOwnerKey, parseKeyFile, type OwnerKey } from "../lib/browser/key-crypto";
import { hashscan } from "../lib/chain/hedera";
import { describeError } from "../ui/errors";
import { Hex } from "./Hex";
import type { OwnerCtx } from "./owner";
import { Seal } from "./Seal";

export function OwnerKeyPanel({ o, children }: { o: OwnerCtx; children?: ReactNode }) {
  const { stored, unlocked } = o.key;
  return (
    <section className="panel reveal" aria-labelledby="key-h" style={{ ["--i" as string]: 5 }}>
      <div className="panel__head">
        <h2 id="key-h">
          <span>05</span>Owner
        </h2>
        <span className="fine">ML-DSA, in this browser</span>
      </div>
      <div className="stack">
        <div className="notice">
          Demo-grade custody. The key is stored in this browser&apos;s IndexedDB, encrypted with
          your passphrase (PBKDF2-SHA-256, 600,000 rounds, AES-GCM). Once unlocked it stays in page
          memory until you lock it or reload. Keep an exported copy somewhere safe.
        </div>
        {o.key.error && <div className="errorbox">{o.key.error}</div>}
        {stored === undefined ? (
          <span className="skeleton" />
        ) : stored === null ? (
          <AddKey />
        ) : (
          <>
            <KeyMatchView o={o} />
            {unlocked ? <Unlocked k={unlocked} /> : <Unlock />}
            <DeleteKey />
          </>
        )}
        {children}
      </div>
    </section>
  );
}

function KeyMatchView({ o }: { o: OwnerCtx }) {
  const facts = o.facts;
  const m = o.keyMatch;
  return (
    <div
      className={`keymatch${m === "match" ? " keymatch--ok" : m === "mismatch" ? " keymatch--bad" : ""}`}
      role="status"
    >
      {m === "match" ? (
        <Seal state="verified" label="This key controls this vault" />
      ) : m === "mismatch" ? (
        <Seal state="failed" label="This key does not control this vault" />
      ) : (
        <Seal
          state="running"
          label={facts ? "Comparing with the vault…" : "Reading the vault's key store…"}
        />
      )}
      <div className="fine">
        {o.key.stored?.alg} expanded-key hash{" "}
        {o.keyHash ? <Hex value={o.keyHash} label="key hash" /> : "…"}
      </div>
      {facts && (
        <div className="fine">
          vault key store{" "}
          <a
            className="ext"
            href={hashscan.contract(facts.ownerPqKey)}
            target="_blank"
            rel="noreferrer"
          >
            {facts.ownerPqKey.slice(0, 10)}…
          </a>{" "}
          sealed with <Hex value={facts.keyHash} label="sealed hash" />
        </div>
      )}
      {o.factsError && !facts && (
        <div className="fine">Could not read the vault&apos;s key store: {o.factsError}</div>
      )}
      {m === "mismatch" && (
        <div className="fine">
          Approvals signed with this key will be refused by the vault. Import the key the vault was
          deployed with.
        </div>
      )}
    </div>
  );
}

function PassphraseForm({
  cta,
  confirm,
  onSubmit,
}: {
  cta: string;
  confirm: boolean;
  onSubmit: (pass: string) => Promise<void>;
}) {
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="stack"
      onSubmit={async (e) => {
        e.preventDefault();
        setErr(null);
        if (confirm && a !== b) return setErr("The passphrases do not match.");
        setBusy(true);
        try {
          await onSubmit(a);
        } catch (x) {
          setErr(describeError(x));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label className="field">
        <span className="label">Passphrase</span>
        <input
          className="input"
          type="password"
          autoComplete={confirm ? "new-password" : "current-password"}
          value={a}
          onChange={(e) => setA(e.target.value)}
          required
          minLength={confirm ? 8 : 1}
        />
      </label>
      {confirm && (
        <label className="field">
          <span className="label">Repeat passphrase</span>
          <input
            className="input"
            type="password"
            autoComplete="new-password"
            value={b}
            onChange={(e) => setB(e.target.value)}
            required
          />
        </label>
      )}
      <div className="row2">
        <button className="btn btn--sm btn--primary" type="submit" disabled={busy}>
          {busy ? "Working…" : cta}
        </button>
      </div>
      {err && (
        <div className="errorbox" role="alert">
          {err}
        </div>
      )}
    </form>
  );
}

function AddKey() {
  const [pending, setPending] = useState<{
    key: OwnerKey;
    source: "file" | "new";
    name?: string;
  } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  if (pending) {
    return (
      <div className="stack">
        <div className="fine">
          {pending.source === "file"
            ? `Imported ${pending.name ?? "key file"}`
            : "Generated a new key"}
          : {pending.key.alg}, checked by signing and verifying a test message.
          {pending.source === "new" &&
            " A new key does not control the deployed vault; its key is fixed at deployment. Export it if you will use it for a new vault."}
        </div>
        <PassphraseForm
          cta="Encrypt and store"
          confirm
          onSubmit={(pass) => ownerKeyActions.save(pending.key, pass)}
        />
        <button type="button" className="linkbtn fine" onClick={() => setPending(null)}>
          Cancel
        </button>
      </div>
    );
  }
  return (
    <div className="stack">
      <p className="fine" style={{ margin: 0 }}>
        No owner key in this browser. Approving proposals, unpausing and changing the policy need
        it.
      </p>
      <div className="row2">
        <button type="button" className="btn btn--sm" onClick={() => file.current?.click()}>
          Import key file
        </button>
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => {
            setErr(null);
            setPending({ key: newOwnerKey("ML-DSA-65"), source: "new" });
          }}
        >
          Generate new
        </button>
        <input
          ref={file}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setErr(null);
            try {
              setPending({ key: parseKeyFile(await f.text()), source: "file", name: f.name });
            } catch (x) {
              setErr(describeError(x));
            }
          }}
        />
      </div>
      <span className="fine">
        Format:{" "}
        <code>{`{ "alg": "ML-DSA-65", "publicKey": "<base64>", "secretKey": "<base64>" }`}</code>
      </span>
      {err && (
        <div className="errorbox" role="alert">
          {err}
        </div>
      )}
    </div>
  );
}

function Unlock() {
  return (
    <PassphraseForm
      cta="Unlock for this session"
      confirm={false}
      onSubmit={(pass) => ownerKeyActions.unlock(pass)}
    />
  );
}

function Unlocked({ k }: { k: OwnerKey }) {
  const exportKey = () => {
    const url = URL.createObjectURL(new Blob([keyFileJson(k)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `lattice-owner-${k.alg.toLowerCase()}.json`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <div className="stack">
      <Seal state="verified" label="Unlocked for this session" />
      <div className="row2">
        <button type="button" className="btn btn--sm" onClick={() => ownerKeyActions.lock()}>
          Lock
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={exportKey}>
          Export key file
        </button>
      </div>
      <span className="fine">The export is unencrypted. Treat the file like a password.</span>
    </div>
  );
}

function DeleteKey() {
  const [sure, setSure] = useState(false);
  return (
    <div className="row2">
      {sure ? (
        <>
          <button
            type="button"
            className="btn btn--sm btn--danger"
            onClick={() => ownerKeyActions.remove().finally(() => setSure(false))}
          >
            Delete it from this browser
          </button>
          <button type="button" className="linkbtn fine" onClick={() => setSure(false)}>
            Keep it
          </button>
        </>
      ) : (
        <button type="button" className="linkbtn fine" onClick={() => setSure(true)}>
          Delete stored key…
        </button>
      )}
    </div>
  );
}
