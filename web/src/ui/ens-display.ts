/** Human names for what an ENS agent profile publishes. */
import type { PaymentEntry } from "../lib/ensip";

const CHAINS: Record<number, { name: string; native: string; explorer?: string }> = {
  1: { name: "Ethereum", native: "ETH", explorer: "https://etherscan.io" },
  11155111: { name: "Sepolia", native: "ETH", explorer: "https://sepolia.etherscan.io" },
  295: { name: "Hedera mainnet", native: "HBAR", explorer: "https://hashscan.io/mainnet" },
  296: { name: "Hedera testnet", native: "HBAR", explorer: "https://hashscan.io/testnet" },
  8453: { name: "Base", native: "ETH", explorer: "https://basescan.org" },
  84532: { name: "Base Sepolia", native: "ETH", explorer: "https://sepolia.basescan.org" },
};

/** Known tokens, keyed by `${chainId}:${lowercase address}`. */
const TOKENS: Record<string, string> = {
  "296:0x0000000000000000000000000000000000001549": "USDC",
  "295:0x000000000000000000000000000000000006f89a": "USDC",
};

export function chainName(chainId: number | bigint): string {
  const id = Number(chainId);
  return CHAINS[id]?.name ?? `chain ${id}`;
}

export type PaymentView = {
  label: string;
  chain: string;
  asset: string;
  token?: string;
  known: boolean;
};

export function describePayment(e: PaymentEntry): PaymentView {
  const chain = CHAINS[e.chainId];
  const chainLabel = chainName(e.chainId);
  if (!e.token) {
    return {
      label: `${chain?.native ?? "native coin"} on ${chainLabel}`,
      chain: chainLabel,
      asset: chain?.native ?? "native coin",
      known: !!chain,
    };
  }
  const sym = TOKENS[`${e.chainId}:${e.token.toLowerCase()}`];
  return {
    label: `${sym ?? "token"} on ${chainLabel}`,
    chain: chainLabel,
    asset: sym ?? e.token,
    token: e.token,
    known: !!sym,
  };
}

export function explorerAddress(chainId: number | bigint, address: string): string | null {
  const c = CHAINS[Number(chainId)];
  if (!c?.explorer) return null;
  return c.explorer.includes("hashscan")
    ? `${c.explorer}/account/${address}`
    : `${c.explorer}/address/${address}`;
}

/** ERC-8004 registry entry link: Hedera testnet registries show on HashScan as contracts. */
export function registryLink(chainId: bigint, registry: string | undefined): string | null {
  if (!registry) return null;
  const c = CHAINS[Number(chainId)];
  if (!c?.explorer) return null;
  return c.explorer.includes("hashscan")
    ? `${c.explorer}/contract/${registry}`
    : `${c.explorer}/address/${registry}`;
}

// ---------------------------------------------------------------- ENSIP-25, both directions

export type RegistrationFacts = {
  /** "name → registry": the name's agent-registration record is set. */
  nameToRegistry: { ok: boolean; text: string };
  /** "registry → name": the registry entry's file names this ENS name. null while checking. */
  registryToName: { ok: boolean; text: string } | null;
  /** Green only when both directions hold. */
  verdict: "verified" | "claimed-by-name" | "not-set" | "checking";
  verdictText: string;
};

const REGISTRY_TEXT: Record<string, string> = {
  ok: "the registration file names this ENS name",
  "no-such-agent": "the registry has no such agent",
  "file-unreachable": "the registration file could not be fetched",
  "file-does-not-name-this-ens": "the registration file does not name this ENS name",
  "unsupported-chain": "the registry is on a chain this page cannot read",
  error: "the registry could not be read",
};

export function registrationFacts(
  nameRecordSet: boolean,
  check: { registry: string; detail?: string } | null,
): RegistrationFacts {
  const nameToRegistry = {
    ok: nameRecordSet,
    text: nameRecordSet ? "record set" : "record not set",
  };
  if (!check) {
    return {
      nameToRegistry,
      registryToName: null,
      verdict: nameRecordSet ? "checking" : "not-set",
      verdictText: nameRecordSet
        ? "checking the registry…"
        : "the name does not claim this registration",
    };
  }
  const ok = check.registry === "ok";
  const text = `${REGISTRY_TEXT[check.registry] ?? check.registry}${!ok && check.detail ? ` (${check.detail})` : ""}`;
  const registryToName = { ok, text };
  if (nameRecordSet && ok)
    return {
      nameToRegistry,
      registryToName,
      verdict: "verified",
      verdictText: "verified both ways",
    };
  if (nameRecordSet)
    return {
      nameToRegistry,
      registryToName,
      verdict: "claimed-by-name",
      verdictText: `claimed by the name only: ${text}`,
    };
  return {
    nameToRegistry,
    registryToName,
    verdict: "not-set",
    verdictText: "the name does not claim this registration",
  };
}
