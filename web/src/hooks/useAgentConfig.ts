"use client";
import { useEffect, useState } from "react";
import type { Address } from "viem";
import { loadSiteKey, SEPOLIA_RPC } from "../lib/browser/agent-key";
import { hederaClient } from "../lib/browser/chain";
import { resolveAgent, sepoliaClient } from "../lib/ens/read";
import { chooseConfig, type AgentConfig } from "../ui/config";
import type { VerifyProfile } from "../ui/verify";

/** Site config: used only when the ENS name does not provide a value (and labelled as such). */
const ENV = {
  topicId: process.env.NEXT_PUBLIC_HCS_TOPIC_ID || null,
  vault: (process.env.NEXT_PUBLIC_VAULT_ADDRESS || null) as Address | null,
};

export type AgentConfigState = {
  loading: boolean;
  config: AgentConfig | null;
  profile: VerifyProfile | null;
};

/** Resolves the agent's ENS name once, then picks key, log topic and vault from it. */
export function useAgentConfig(name: string | null): AgentConfigState {
  const [s, setS] = useState<{
    for: string | null;
    config: AgentConfig;
    profile: VerifyProfile | null;
  } | null>(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      let profile: VerifyProfile | null = null;
      let lookupError: string | null = null;
      if (name) {
        try {
          profile = await resolveAgent(name, {
            client: sepoliaClient(SEPOLIA_RPC),
            accountChainClient: hederaClient(),
          });
        } catch (e) {
          lookupError = (e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 120);
        }
      }
      const siteKey =
        profile?.resolver && profile.pqKey ? null : await loadSiteKey().catch(() => null);
      const config = chooseConfig({ name, profile, lookupError, siteKey, env: ENV });
      if (alive) setS({ for: name, config, profile });
    })();
    return () => {
      alive = false;
    };
  }, [name]);
  const current = s && s.for === name ? s : null;
  return { loading: !current, config: current?.config ?? null, profile: current?.profile ?? null };
}
