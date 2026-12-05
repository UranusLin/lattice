"use client";
import { useCallback, useMemo } from "react";
import type { Address } from "viem";
import { useAgentKey } from "../hooks/useAgentKey";
import { useDashboardState } from "../hooks/useDashboardState";
import { useDecisionLog } from "../hooks/useDecisionLog";
import { useKeyMatch } from "../hooks/useKeyMatch";
import { useNow } from "../hooks/useNow";
import { useOwnerFacts } from "../hooks/useOwnerFacts";
import { useOwnerKey } from "../hooks/useOwnerKey";
import { useWallet } from "../hooks/useWallet";
import { VaultPanel } from "./VaultPanel";
import { LogPanel } from "./LogPanel";
import { MarketStrip } from "./MarketStrip";
import type { OwnerCtx } from "./owner";
import { OwnerControls } from "./OwnerControls";
import { OwnerKeyPanel } from "./OwnerKeyPanel";
import { Proposals } from "./Proposals";
import { RunAgent } from "./RunAgent";
import { Seal } from "./Seal";
import { AGENT_ENS_NAME, Footer, TopBar } from "./TopBar";
import { WalletButton } from "./WalletButton";

const ENV_VAULT = (process.env.NEXT_PUBLIC_VAULT_ADDRESS || null) as Address | null;
const ENV_TOPIC = process.env.NEXT_PUBLIC_HCS_TOPIC_ID || null;

export function Dashboard() {
  const now = useNow();
  const state = useDashboardState();
  const s = state.data;
  const vault = ENV_VAULT ?? s?.vault.address ?? null;
  const topicId = ENV_TOPIC ?? s?.topicId ?? null;

  const agentKey = useAgentKey(AGENT_ENS_NAME);
  const log = useDecisionLog(topicId, agentKey.key?.publicKey ?? null, !agentKey.loading);

  const wallet = useWallet();
  const facts = useOwnerFacts(vault);
  const key = useOwnerKey();
  const match = useKeyMatch(key.stored ?? null, facts.data?.keyHash ?? null);

  const refreshState = state.refresh;
  const refreshFacts = facts.refresh;
  const refreshLog = log.refresh;
  const refresh = useCallback(() => {
    refreshState();
    refreshFacts();
    refreshLog();
    // /api/state caches for 15 s: read again once that window has passed.
    window.setTimeout(() => {
      refreshState();
      refreshLog();
    }, 16_000);
  }, [refreshState, refreshFacts, refreshLog]);

  const owner: OwnerCtx = useMemo(
    () => ({
      vault,
      wallet,
      facts: facts.data,
      factsError: facts.error,
      key,
      keyMatch: match.match,
      keyHash: match.hash,
      refresh,
    }),
    [vault, wallet, facts.data, facts.error, key, match.match, match.hash, refresh],
  );

  const stats = log.data?.stats;
  const keyed = !!log.data?.keyed;
  const verifiedAll =
    stats &&
    keyed &&
    stats.records > 0 &&
    stats.signaturesValid === stats.records &&
    stats.chainBroken === 0 &&
    stats.unreadable === 0;
  const readoutState = !stats
    ? "running"
    : !keyed
      ? "unverified"
      : verifiedAll
        ? "verified"
        : "failed";

  return (
    <>
      <TopBar current="vault" right={<WalletButton w={wallet} />} />
      <main id="main" className="shell">
        <section className="hero reveal" style={{ ["--i" as string]: 0 }}>
          <div>
            <h1>
              A treasury agent whose every decision is <em>signed post-quantum</em> and checked
              here.
            </h1>
            <p>
              The agent rebalances this vault between HBAR and USDC on Hedera testnet, inside limits
              the contract enforces. Larger trades wait for the owner, whose approval needs a wallet
              signature and an ML-DSA signature the vault verifies on-chain.
            </p>
          </div>
          <div className="readout" aria-live="polite">
            <span className="label">Signatures checked in this browser</span>
            <span className="readout__seal">
              <Seal
                state={readoutState}
                sweep={readoutState === "verified"}
                size={26}
                hideLabel
                label={readoutState}
              />
            </span>
            <span className="readout__big">
              {stats ? (
                <>
                  {keyed ? stats.signaturesValid : 0}
                  <small> / {stats.records}</small>
                </>
              ) : (
                <small>…</small>
              )}
            </span>
            <span className="fine">
              {!stats
                ? "reading the log"
                : !keyed
                  ? "no agent key, not checked"
                  : verifiedAll
                    ? `valid ML-DSA-65, chain ${stats.windowStart ? "linked within this window" : "intact"}`
                    : `${stats.records - stats.signaturesValid} invalid, ${stats.chainBroken} broken link(s)`}
            </span>
          </div>
        </section>

        <MarketStrip s={s} now={now} />

        <div className="grid">
          <div className="col">
            <VaultPanel s={s} error={state.error} now={now} owner={facts.data?.owner ?? null} />
            <LogPanel log={log} k={agentKey} topicId={topicId} />
          </div>
          <aside className="col col--side" aria-label="Owner">
            <Proposals s={s} now={now} o={owner} />
            <RunAgent onDone={refresh} />
            <OwnerKeyPanel o={owner}>
              <OwnerControls s={s} o={owner} />
            </OwnerKeyPanel>
          </aside>
        </div>
        <Footer />
      </main>
    </>
  );
}
