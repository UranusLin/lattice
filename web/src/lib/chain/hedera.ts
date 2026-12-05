/**
 * Hedera testnet: chain definition, mirror node, HashScan links, unit and id helpers.
 * Browser-safe (no Node-only imports).
 *
 * Units: inside contracts and in ABI arguments HBAR is tinybars (8 decimals). On the JSON-RPC
 * wire (`eth_getBalance`, tx `value`, `eth_gasPrice`) it is weibars (18 decimals).
 * Source: ethglobal-research/hedera.md §1.4 (docs.hedera.com/evm/differences/hbar-decimals).
 */
import { defineChain, getAddress, type Address } from "viem";

export const HEDERA_TESTNET_CHAIN_ID = 296;
export const DEFAULT_RPC_URL = "https://testnet.hashio.io/api";
export const DEFAULT_MIRROR_URL = "https://testnet.mirrornode.hedera.com";

function env(name: string): string | undefined {
  // `process` exists in Node and in Next bundles (inlined for NEXT_PUBLIC_*); guard for plain browsers.
  if (typeof process === "undefined" || !process.env) return undefined;
  const v = process.env[name];
  return v && v.length > 0 ? v : undefined;
}

export function rpcUrl(): string {
  return env("HEDERA_RPC_URL") ?? DEFAULT_RPC_URL;
}

export function mirrorUrl(): string {
  return (
    env("HEDERA_MIRROR_URL") ??
    env("NEXT_PUBLIC_HEDERA_MIRROR_URL") ??
    DEFAULT_MIRROR_URL
  ).replace(/\/+$/, "");
}

export function hederaTestnet(url: string = rpcUrl()) {
  return defineChain({
    id: HEDERA_TESTNET_CHAIN_ID,
    name: "Hedera Testnet",
    // Native currency as seen on the JSON-RPC wire (weibars, 18 decimals).
    nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
    rpcUrls: { default: { http: [url] } },
    blockExplorers: { default: { name: "HashScan", url: "https://hashscan.io/testnet" } },
    testnet: true,
  });
}

// ---------------------------------------------------------------- units

export const WEIBARS_PER_TINYBAR = 10n ** 10n;
export const TINYBARS_PER_HBAR = 10n ** 8n;

export function tinybarsToWei(tinybars: bigint): bigint {
  return tinybars * WEIBARS_PER_TINYBAR;
}

/** Truncates sub-tinybar dust (the relay rejects values below 1 tinybar anyway). */
export function weiToTinybars(wei: bigint): bigint {
  return wei / WEIBARS_PER_TINYBAR;
}

/** Fixed-point decimal string of `amount` with `decimals` places, trailing zeros trimmed. */
export function formatUnitsStr(amount: bigint, decimals: number): string {
  const neg = amount < 0n;
  const a = neg ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = a / base;
  const frac = (a % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

// ---------------------------------------------------------------- ids

const ENTITY_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/** `0.0.x` → long-zero EVM address (the form HTS tokens and contracts without an alias use). */
export function entityIdToAddress(id: string): Address {
  const m = ENTITY_RE.exec(id);
  if (!m) throw new Error(`not a Hedera entity id: ${id}`);
  const [shard, realm, num] = [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])];
  const hex =
    shard.toString(16).padStart(8, "0") +
    realm.toString(16).padStart(16, "0") +
    num.toString(16).padStart(16, "0");
  return getAddress(`0x${hex}`);
}

/** Long-zero EVM address → `0.0.x`, or null when the address is an ECDSA alias (not long-zero). */
export function addressToEntityId(address: string): string | null {
  const a = address.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(a)) throw new Error(`not an EVM address: ${address}`);
  const shard = BigInt(`0x${a.slice(2, 10)}`);
  const realm = BigInt(`0x${a.slice(10, 26)}`);
  const num = BigInt(`0x${a.slice(26, 42)}`);
  // Heuristic used by the mirror node too: long-zero addresses have shard and realm 0 and a small num.
  if (shard !== 0n || realm !== 0n || num >= 2n ** 40n) return null;
  return `${shard}.${realm}.${num}`;
}

/** Address of `0.0.x` or an EVM address string, checksummed. */
export function toAddress(idOrAddress: string): Address {
  return ENTITY_RE.test(idOrAddress) ? entityIdToAddress(idOrAddress) : getAddress(idOrAddress);
}

/** Looks up the Hedera account id behind an EVM address (alias) on the mirror node. */
export async function resolveAccountId(
  address: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const res = await fetchImpl(`${mirrorUrl()}/api/v1/accounts/${address}`);
  if (!res.ok) throw new Error(`mirror node: account ${address} not found (HTTP ${res.status})`);
  const body = (await res.json()) as { account?: string };
  if (!body.account) throw new Error(`mirror node: no account id for ${address}`);
  return body.account;
}

// ---------------------------------------------------------------- HashScan

const HASHSCAN = "https://hashscan.io/testnet";

export const hashscan = {
  tx: (hashOrId: string) => `${HASHSCAN}/transaction/${hashOrId}`,
  address: (addressOrId: string) => `${HASHSCAN}/account/${addressOrId}`,
  contract: (addressOrId: string) => `${HASHSCAN}/contract/${addressOrId}`,
  token: (id: string) => `${HASHSCAN}/token/${id}`,
  topic: (topicId: string) => `${HASHSCAN}/topic/${topicId}`,
  topicMessage: (topicId: string, seq: number) => `${HASHSCAN}/topic/${topicId}/message/${seq}`,
};
