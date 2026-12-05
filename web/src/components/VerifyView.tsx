"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { bytesToHex, keccak256 } from "viem";
import { readEnvelopes } from "../agent/hcs-read";
import { sepoliaClient, resolveAgent, type AgentRegistration } from "../lib/ens/read";
import { verifyRegistration, type RegistrationCheck } from "../lib/ens/registration";
import { SEPOLIA_EXPLORER } from "../lib/ens/contracts";
import { hederaClient, MIRROR_URL, topicExists, txEvidence } from "../lib/browser/chain";
import { SEPOLIA_RPC } from "../lib/browser/agent-key";
import { hashscan } from "../lib/chain/hedera";
import {
  chainName,
  describePayment,
  explorerAddress,
  registrationFacts,
  registryLink,
} from "../ui/ens-display";
import { formatUtc, shortHex } from "../ui/format";
import type { LogRow } from "../ui/log";
import {
  allPassed,
  runVerify,
  summaryLine,
  type OnchainMatch,
  type Step,
  type VerifyDeps,
  type VerifyProfile,
  type VerifyState,
} from "../ui/verify";
import { LogList } from "./DecisionLog";
import { Hex } from "./Hex";
import { Seal, type SealState } from "./Seal";
import { AGENT_ENS_NAME, Footer, TopBar } from "./TopBar";

const liveDeps: VerifyDeps = {
  resolve: (name) =>
    resolveAgent(name, { client: sepoliaClient(SEPOLIA_RPC), accountChainClient: hederaClient() }),
  topicExists: (topicId) => topicExists(topicId),
  readLog: (topicId) =>
    readEnvelopes(topicId, { order: "asc", limit: 5000, maxPages: 300, baseUrl: MIRROR_URL }),
  txEvidence: (hash) => txEvidence(hash),
};

const STEP_SEAL: Record<Step["status"], SealState> = {
  pending: "pending",
  running: "running",
  ok: "verified",
  partial: "unverified",
  failed: "failed",
  skipped: "skipped",
};

const STEP_TEXT: Record<Step["status"], string> = {
  pending: "pending",
  running: "running",
  ok: "ok",
  partial: "partly checked",
  failed: "failed",
  skipped: "skipped",
};

export function VerifyView() {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const fromUrl = params.get("name");
  const [input, setInput] = useState(fromUrl ?? AGENT_ENS_NAME ?? "");
  const [state, setState] = useState<VerifyState | null>(null);
  const run = useRef<{ aborted: boolean } | null>(null);

  const start = useCallback((name: string) => {
    if (run.current) run.current.aborted = true;
    const signal = { aborted: false };
    run.current = signal;
    void runVerify(
      name,
      liveDeps,
      (s) => {
        if (!signal.aborted) setState(s);
      },
      signal,
    );
  }, []);

  // A name in the URL runs on load (shareable links); otherwise wait for submit.
  const ranFor = useRef<string | null>(null);
  useEffect(() => {
    if (fromUrl && ranFor.current !== fromUrl) {
      ranFor.current = fromUrl;
      start(fromUrl);
    }
  }, [fromUrl, start]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const name = input.trim().toLowerCase();
    if (!name) return;
    ranFor.current = name;
    router.replace(`${pathname}?name=${encodeURIComponent(name)}`, { scroll: false });
    start(name);
  };

  const busy = !!state && !state.done;
  return (
    <>
      <TopBar current="verify" />
      <main id="main" className="shell">
        <section className="verify-hero reveal">
          <span className="label">Verify an agent</span>
          <h1>Check an agent&apos;s decision log against the key its ENS name publishes.</h1>
          <p>
            Everything runs in this browser: the name is resolved live on Sepolia ENS, the log is
            read from the Hedera mirror node, every ML-DSA signature and hash link is checked here,
            and each action is matched with the vault event on Hedera. This site is not trusted for
            any of it.
          </p>
          <form className="verify-form" onSubmit={submit} role="search">
            <label className="sr-only" htmlFor="ens">
              ENS name
            </label>
            <input
              id="ens"
              className="input mono"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="agent.example.eth"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="none"
            />
            <button className="btn btn--primary" type="submit" disabled={busy || !input.trim()}>
              {busy ? "Verifying…" : "Verify"}
            </button>
          </form>
        </section>

        {!state ? (
          <div className="empty reveal" style={{ ["--i" as string]: 1 }}>
            Enter any ENS name. Lattice agents publish a{" "}
            <span className="mono">pq-key[ml-dsa-65]</span> data record and an{" "}
            <span className="mono">agent-log</span> text record; other names will show what they
            have.
          </div>
        ) : (
          <Report s={state} />
        )}
        <Footer />
      </main>
    </>
  );
}

function Report({ s }: { s: VerifyState }) {
  return (
    <div className="vgrid">
      <aside className="col col--side">
        <section className="panel" aria-labelledby="steps-h">
          <div className="panel__head">
            <h2 id="steps-h">
              <span>01</span>Steps
            </h2>
            <span className="fine mono">{s.name}</span>
          </div>
          <ol className="pipeline" aria-live="polite">
            {s.steps.map((st, i) => (
              <li key={st.id} data-status={st.status}>
                <span className="pipeline__n">0{i + 1}</span>
                <div className="stack" style={{ gap: 4 }}>
                  <div className="pipeline__title">{st.label}</div>
                  <Seal state={STEP_SEAL[st.status]} label={STEP_TEXT[st.status]} size={12} />
                  {st.detail && <div className="fine">{st.detail}</div>}
                  <StepData id={st.id} s={s} />
                </div>
              </li>
            ))}
          </ol>
        </section>
      </aside>
      <div className="col">
        {s.summary && <Summary s={s} />}
        <Outcome s={s} />
        {s.profile && s.profile.resolver && <Profile p={s.profile} />}
        {s.rows && s.topicId && (
          <section className="panel" aria-labelledby="vlog-h">
            <div className="panel__head">
              <h2 id="vlog-h">
                <span>03</span>Records
              </h2>
              <a
                className="ext fine"
                href={hashscan.topic(s.topicId)}
                target="_blank"
                rel="noreferrer"
              >
                HCS topic {s.topicId}
              </a>
            </div>
            {s.rows.length === 0 ? (
              <div className="empty">The topic has no records.</div>
            ) : (
              <LogList
                rows={s.rows}
                topicId={s.topicId}
                extra={(row) => <MatchView row={row} s={s} />}
              />
            )}
          </section>
        )}
      </div>
    </div>
  );
}

function Outcome({ s }: { s: VerifyState }) {
  if (!s.done) return null;
  if (s.outcome === "no-resolve")
    return (
      <div className="notice">
        <strong>{s.name}</strong> does not resolve on Sepolia ENS. Check the spelling, or the name
        may not be registered yet.
      </div>
    );
  if (s.outcome === "no-key")
    return (
      <div className="notice">
        <strong>{s.name}</strong> resolves, but it publishes no{" "}
        <span className="mono">pq-key[ml-dsa-65]</span> or{" "}
        <span className="mono">pq-key[ml-dsa-44]</span> record. Without a key from the name, its log
        cannot be verified{s.rows ? "; the records below are shown unverified" : ""}.
      </div>
    );
  if (s.outcome === "no-log")
    return (
      <div className="notice">
        This name publishes no readable <span className="mono">agent-log</span> record, so there is
        no log to check.
      </div>
    );
  if (s.outcome === "error")
    return <div className="errorbox">Verification stopped. The failing step says why.</div>;
  return null;
}

function Summary({ s }: { s: VerifyState }) {
  const sum = s.summary!;
  const keyed = !!s.profile?.pqKey;
  // Green only when every step passed and at least one signed record verified. Nothing to check is
  // not a pass.
  const allOk = allPassed(s);
  const anyFailed = s.steps.some((x) => x.status === "failed");
  return (
    <section className="summary reveal" aria-label="Summary">
      <div>
        <span className="label">Records</span>
        <span className="readout__big">{sum.records}</span>
      </div>
      <div>
        <span className="label">Signatures valid</span>
        <span
          className="readout__big"
          style={keyed && sum.signaturesValid < sum.records ? { color: "var(--alarm)" } : undefined}
        >
          {keyed ? sum.signaturesValid : "–"}
        </span>
      </div>
      <div>
        <span className="label">Chain</span>
        <Seal
          state={sum.chainIntact ? "verified" : sum.records === 0 ? "unverified" : "failed"}
          label={sum.chainIntact ? "Intact" : sum.records === 0 ? "No records" : "Broken"}
          size={20}
          sweep={sum.chainIntact}
        />
      </div>
      <div>
        <span className="label">Matched on-chain</span>
        <span className="readout__big">
          {sum.matched}
          <small> / {sum.actions}</small>
        </span>
      </div>
      <div className="summary__line">
        <Seal
          state={allOk ? "verified" : anyFailed ? "failed" : "unverified"}
          hideLabel
          label={
            allOk
              ? "all checks passed"
              : anyFailed
                ? "some checks failed"
                : "not everything could be checked"
          }
        />{" "}
        {summaryLine(sum, keyed)}.
      </div>
    </section>
  );
}

function StepData({ id, s }: { id: Step["id"]; s: VerifyState }) {
  const p = s.profile;
  if (id === "resolve" && p?.resolver)
    return (
      <a
        className="ext fine"
        href={`${SEPOLIA_EXPLORER}/address/${p.resolver}`}
        target="_blank"
        rel="noreferrer"
      >
        resolver {shortHex(p.resolver)}
      </a>
    );
  if (id === "key" && p?.pqKey) {
    const hex = bytesToHex(p.pqKey.publicKey);
    return (
      <div className="fine stack" style={{ gap: 2 }}>
        <span>
          key <Hex value={hex} label="public key" />
        </span>
        <span>
          keccak256 <Hex value={keccak256(p.pqKey.publicKey)} label="key hash" />
        </span>
      </div>
    );
  }
  if (id === "log" && s.topicId)
    return (
      <a
        className="ext fine"
        href={`${MIRROR_URL}/api/v1/topics/${s.topicId}/messages?order=asc`}
        target="_blank"
        rel="noreferrer"
      >
        raw mirror node data
      </a>
    );
  if (id === "onchain") {
    const ms = Object.values(s.matches);
    if (!ms.length) return null;
    return (
      <details className="fine">
        <summary style={{ cursor: "pointer" }}>{ms.length} transaction(s)</summary>
        <ul style={{ margin: "6px 0 0", paddingLeft: 16 }}>
          {ms.map((m) => (
            <li key={m.hcsSeq}>
              {m.tx ? (
                <a className="ext" href={hashscan.tx(m.tx)} target="_blank" rel="noreferrer">
                  {shortHex(m.tx)}
                </a>
              ) : (
                `HCS #${m.hcsSeq} (no transaction)`
              )}{" "}
              {m.state}
            </li>
          ))}
        </ul>
      </details>
    );
  }
  return null;
}

const MATCH_LABEL: Record<OnchainMatch["state"], string> = {
  matched: "On-chain match",
  "not-comparable": "Not comparable",
  mismatch: "No match",
  reverted: "Reverted, as recorded",
  "not-found": "Transaction not found",
  "missing-tx": "No transaction",
  error: "Could not read",
};

const CHECK_SEAL: Record<OnchainMatch["checks"][number]["result"], SealState> = {
  ok: "verified",
  failed: "failed",
  "n/a": "unverified",
};

function MatchView({ row, s }: { row: LogRow; s: VerifyState }) {
  const seq = row.outcome?.entry.sequenceNumber;
  if (seq === undefined) return null;
  const m: OnchainMatch | undefined = s.matches[seq];
  if (!m) {
    if (!row.tx) return null;
    return <Seal state="running" label="Reading the vault transaction…" size={14} />;
  }
  const good = m.state === "matched";
  const neutral = m.state === "reverted" || m.state === "not-comparable";
  return (
    <div className={`notice${good ? " notice--accent" : neutral ? "" : " notice--alarm"}`}>
      <div className="row2" style={{ gap: 12 }}>
        <Seal
          state={good ? "verified" : neutral ? "unverified" : "failed"}
          label={MATCH_LABEL[m.state]}
          size={14}
        />
        <span>{m.note}.</span>
      </div>
      <table className="checks">
        <caption className="sr-only">What was compared</caption>
        <tbody>
          {m.checks.map((c, i) => (
            <tr key={i}>
              <td>
                <Seal state={CHECK_SEAL[c.result]} hideLabel label={c.result} size={11} />
              </td>
              <th scope="row">{c.label}</th>
              <td>{c.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="fine" style={{ display: "grid", gap: 2 }}>
        {m.expected && (
          <span>
            decision hash <Hex value={m.expected} label="expected hash" />
          </span>
        )}
        {m.event && (
          <span>
            {m.event.name}.recordHash <Hex value={m.event.recordHash} label="event hash" /> from{" "}
            <a
              className="ext"
              href={hashscan.contract(m.event.address)}
              target="_blank"
              rel="noreferrer"
            >
              {shortHex(m.event.address)}
            </a>
          </span>
        )}
      </div>
    </div>
  );
}

function Rec({ k, tag, children }: { k: string; tag?: string; children: ReactNode }) {
  return (
    <>
      <dt>
        {k}
        {tag && <span className="tag">{tag}</span>}
      </dt>
      <dd>{children}</dd>
    </>
  );
}

const none = <span className="muted">not set</span>;

function Profile({ p }: { p: VerifyProfile }) {
  return (
    <section className="panel profile" aria-labelledby="prof-h">
      <div className="panel__head">
        <h2 id="prof-h">
          <span>02</span>Profile
        </h2>
        <span className="fine">read live from Sepolia ENS</span>
      </div>
      <dl>
        <Rec k="name">
          <span className="mono">{p.name}</span>
        </Rec>
        <Rec k="addr (60)" tag="ENSIP-9">
          {p.addr60 ? <Hex value={p.addr60} label="address" /> : none}
        </Rec>
        <Rec k="addr (Hedera testnet)" tag="ENSIP-11">
          {p.addrHedera ? (
            <>
              <Hex value={p.addrHedera} label="Hedera address" />{" "}
              <a
                className="ext fine"
                href={hashscan.address(p.addrHedera)}
                target="_blank"
                rel="noreferrer"
              >
                HashScan
              </a>
            </>
          ) : (
            none
          )}
        </Rec>
        <Rec k="agent-context" tag="ENSIP-26">
          {p.texts["agent-context"] ?? none}
        </Rec>
        <Rec k="agent-endpoint[web]" tag="ENSIP-26">
          {p.texts["agent-endpoint[web]"] ? (
            /^https?:\/\//.test(p.texts["agent-endpoint[web]"]) ? (
              <a
                className="ext"
                href={p.texts["agent-endpoint[web]"]}
                target="_blank"
                rel="noreferrer noopener"
              >
                {p.texts["agent-endpoint[web]"]}
              </a>
            ) : (
              <span className="mono">{p.texts["agent-endpoint[web]"]}</span>
            )
          ) : (
            none
          )}
        </Rec>
        <Rec k="agent-endpoint[mcp]" tag="ENSIP-26">
          {p.texts["agent-endpoint[mcp]"] ? (
            <span className="mono">{p.texts["agent-endpoint[mcp]"]}</span>
          ) : (
            none
          )}
        </Rec>
        <Rec k="agent-registration" tag="ENSIP-25">
          {p.registrations.length === 0 ? (
            <span className="muted">
              no registry hint on this name, so no ERC-8004 entry was looked up
            </span>
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {p.registrations.map((r) => (
                <RegistrationView key={r.key} name={p.name} r={r} />
              ))}
            </div>
          )}
        </Rec>
        <Rec k="accounts[296]" tag="ENSIP-28">
          {p.accountProofs.length === 0 ? (
            none
          ) : (
            <div className="stack" style={{ gap: 6 }}>
              {p.accountProofs.map((a) => {
                const expired = !a.valid && a.reason === "proof expired";
                return (
                  <div key={a.account}>
                    <Hex value={a.account} label="account" />{" "}
                    <Seal
                      state={a.valid ? "verified" : expired ? "unverified" : "failed"}
                      label={
                        a.valid
                          ? "consent verified"
                          : expired
                            ? "consent expired"
                            : "consent unverified"
                      }
                      size={12}
                    />
                    <div className="fine">
                      {a.valid
                        ? `signed by the account (EIP-712), valid until ${formatUtc(Number(a.expiresAt), true)}${a.codeChecked ? ", account has no code" : ""}`
                        : a.reason}
                    </div>
                    {explorerAddress(296, a.account) && (
                      <a
                        className="ext fine"
                        href={explorerAddress(296, a.account)!}
                        target="_blank"
                        rel="noreferrer"
                      >
                        HashScan
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Rec>
        <Rec k="payment-preference" tag="ENSIP-31">
          {p.paymentPreference && p.paymentPreference.length ? (
            <ol style={{ margin: 0, paddingLeft: 18 }}>
              {p.paymentPreference.map((e, i) => {
                const v = describePayment(e);
                return (
                  <li key={i}>
                    {v.label}
                    {v.token && (
                      <span className="fine">
                        {" "}
                        <Hex value={v.token} label="token" />
                      </span>
                    )}
                  </li>
                );
              })}
            </ol>
          ) : (
            none
          )}
        </Rec>
        <Rec k={`pq-key[${p.pqKey?.alg.toLowerCase() ?? "ml-dsa-65"}]`} tag="project-defined">
          {p.pqKey ? (
            <>
              {p.pqKey.alg}, {p.pqKey.publicKey.length} bytes, keccak256{" "}
              <Hex value={keccak256(p.pqKey.publicKey)} label="key hash" />
            </>
          ) : (
            none
          )}
        </Rec>
        <Rec k="agent-vault" tag="project-defined">
          {p.vault ? (
            <>
              <span className="mono">
                eip155:{String(p.vault.chainId)}:{shortHex(p.vault.address)}
              </span>{" "}
              <a
                className="ext fine"
                href={hashscan.contract(p.vault.address)}
                target="_blank"
                rel="noreferrer"
              >
                HashScan
              </a>
            </>
          ) : (
            <span className="muted">not set: actions cannot be tied to a vault</span>
          )}
        </Rec>
        <Rec k="agent-log" tag="project-defined">
          {p.texts["agent-log"] ? <span className="mono">{p.texts["agent-log"]}</span> : none}
        </Rec>
        {p.errors.length > 0 && (
          <Rec k="unreadable records">
            <ul style={{ margin: 0, paddingLeft: 18, color: "#ffd2cf" }}>
              {p.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          </Rec>
        )}
      </dl>
      <p className="fine" style={{ margin: "14px 0 0" }}>
        <span className="mono">pq-key[…]</span>, <span className="mono">agent-log</span> and{" "}
        <span className="mono">agent-vault</span> are keys defined by this project, not ENSIPs.
      </p>
    </section>
  );
}

/** ENSIP-25 both ways: the name claims the registry entry, and the entry's file names the name. */
function RegistrationView({ name, r }: { name: string; r: AgentRegistration }) {
  const [check, setCheck] = useState<RegistrationCheck | null>(null);
  useEffect(() => {
    let alive = true;
    void verifyRegistration(
      name,
      { registry7930: r.registry7930, agentId: r.agentId },
      { client: sepoliaClient(SEPOLIA_RPC), nameRecordValue: r.value },
    ).then((c) => {
      if (alive) setCheck(c);
    });
    return () => {
      alive = false;
    };
  }, [name, r.registry7930, r.agentId, r.value]);
  const f = registrationFacts(r.nameRecordSet, check);
  const link = registryLink(r.chainId, r.registry);
  const label =
    f.verdict === "verified"
      ? "verified both ways"
      : f.verdict === "checking"
        ? "checking the registry"
        : f.verdict === "not-set"
          ? "not claimed by the name"
          : "claimed by the name only";
  return (
    <div className="stack" style={{ gap: 4 }}>
      <div>
        agent #{r.agentId} in the ERC-8004 registry on {chainName(r.chainId)}{" "}
        {link && (
          <a className="ext fine" href={link} target="_blank" rel="noreferrer">
            {shortHex(r.registry ?? "")}
          </a>
        )}
      </div>
      <Seal
        state={
          f.verdict === "verified"
            ? "verified"
            : f.verdict === "checking"
              ? "running"
              : "unverified"
        }
        label={label}
        size={12}
      />
      <div className="fine">
        name → registry: {f.nameToRegistry.text}
        <br />
        registry → name: {f.registryToName ? f.registryToName.text : "checking…"}
        {check?.uri && /^https?:\/\//.test(check.uri) && (
          <>
            {" "}
            (
            <a className="ext" href={check.uri} target="_blank" rel="noreferrer noopener">
              registration file
            </a>
            )
          </>
        )}
      </div>
      <div className="fine mono" style={{ overflowWrap: "anywhere" }}>
        {r.key}
      </div>
    </div>
  );
}
