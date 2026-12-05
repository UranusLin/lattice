"use client";
import { useCallback, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useAgentConfig } from "../hooks/useAgentConfig";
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

export function Dashboard() {
  const now = useNow();
  // One configured value: the agent's ENS name. Key, log topic and vault come from it.
  const name = useSearchParams().get("name")?.trim().toLowerCase() || AGENT_ENS_NAME;
  const cfg = useAgentConfig(name);
  const c = cfg.config;
  const vault = c?.vault?.value ?? null;
  const topicId = c?.topicId?.value ?? null;

  const state = useDashboardState(vault, !cfg.loading);
  const s = state.data;
  // The server reads the vault it is configured with; if that is not the name's vault, say so and
  // keep owner actions off (the proposals shown would belong to another vault).
  const stateVault = s?.vault.address ?? null;
  const vaultMismatch = !!(vault && stateVault && vault.toLowerCase() !== stateVault.toLowerCase());

  const log = useDecisionLog(topicId, c?.key?.value.publicKey ?? null, !cfg.loading);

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
      blocked: vaultMismatch
        ? "The vault state shown is not for the vault this name publishes; owner actions are off."
        : null,
    }),
    [vault, wallet, facts.data, facts.error, key, match.match, match.hash, refresh, vaultMismatch],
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
      <TopBar current="vault" name={name} right={<WalletButton w={wallet} />} />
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
            <VaultPanel
              s={s}
              error={state.error}
              now={now}
              owner={facts.data?.owner ?? null}
              vault={c?.vault ?? null}
              vaultMismatch={vaultMismatch}
              loading={cfg.loading}
            />
            <LogPanel log={log} cfg={cfg} />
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
