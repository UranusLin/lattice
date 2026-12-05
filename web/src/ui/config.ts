/**
 * Where the dashboard gets the agent's key, log topic and vault: from the agent's ENS name. Site
 * configuration is only a fallback when the name does not provide a value, and every value carries
 * its source so the page can label it.
 */
import type { Address } from "viem";
import { parseLogPointer } from "../lib/ensip";
import type { PqAlg } from "../lib/pq";
import type { VerifyProfile } from "./verify";

export type Source = "ens" | "site";
export type Sourced<T> = { value: T; source: Source; note?: string };

export type AgentConfig = {
  name: string | null;
  /** Why the name could not be used at all (not resolved, lookup failed), if so. */
  ensNote: string | null;
  key: Sourced<{ alg: PqAlg; publicKey: Uint8Array }> | null;
  topicId: Sourced<string> | null;
  vault: Sourced<Address> | null;
  /** The agent's Hedera address from the name, if any. */
  agentAddress: Address | null;
};

export type ConfigInput = {
  name: string | null;
  /** The resolved profile; null when the lookup failed or the name has no resolver. */
  profile: VerifyProfile | null;
  lookupError?: string | null;
  siteKey: { alg: PqAlg; publicKey: Uint8Array } | null;
  env: { topicId: string | null; vault: Address | null };
};

export function chooseConfig(i: ConfigInput): AgentConfig {
  const resolved = !!i.profile?.resolver;
  const ensNote = !i.name
    ? "no ENS name configured"
    : i.lookupError
      ? `ENS lookup failed: ${i.lookupError}`
      : !resolved
        ? "ENS name not resolved"
        : null;
  const p = resolved ? i.profile! : null;
  const fallbackNote = (what: string) => ensNote ?? `the name has no ${what} record`;

  let key: AgentConfig["key"] = null;
  if (p?.pqKey) key = { value: p.pqKey, source: "ens" };
  else if (i.siteKey) key = { value: i.siteKey, source: "site", note: fallbackNote("pq-key") };

  let topicId: AgentConfig["topicId"] = null;
  let logNote: string | null = null;
  const pointer = p?.texts["agent-log"];
  if (pointer) {
    try {
      const lp = parseLogPointer(pointer);
      if (lp.network === "testnet") topicId = { value: lp.topicId, source: "ens" };
      else logNote = `agent-log is on Hedera ${lp.network}`;
    } catch {
      logNote = `agent-log "${pointer}" is not a log pointer`;
    }
  }
  if (!topicId && i.env.topicId)
    topicId = { value: i.env.topicId, source: "site", note: logNote ?? fallbackNote("agent-log") };

  let vault: AgentConfig["vault"] = null;
  if (p?.vault && BigInt(p.vault.chainId) === 296n)
    vault = { value: p.vault.address, source: "ens" };
  else if (i.env.vault)
    vault = {
      value: i.env.vault,
      source: "site",
      note: p?.vault ? `agent-vault names chain ${p.vault.chainId}` : fallbackNote("agent-vault"),
    };

  return { name: i.name, ensNote, key, topicId, vault, agentAddress: p?.addrHedera ?? null };
}

/** "from ENS" / "from site config (ENS name not resolved)". */
export function sourceLabel(s: Sourced<unknown> | null): string {
  if (!s) return "not available";
  return s.source === "ens" ? "from ENS" : `from site config (${s.note ?? "ENS not used"})`;
}
