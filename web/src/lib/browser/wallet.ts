/**
 * Injected wallet (EIP-1193, `window.ethereum`) on Hedera testnet, through viem. No connector library.
 */
import { createWalletClient, custom, getAddress, type Address, type WalletClient } from "viem";
import { HEDERA_TESTNET_CHAIN_ID } from "../chain/hedera";
import { HEDERA_CHAIN, RPC_URL } from "./chain";

export type Eip1193 = {
  request(args: { method: string; params?: unknown }): Promise<unknown>;
  on?(event: string, fn: (...args: unknown[]) => void): void;
  removeListener?(event: string, fn: (...args: unknown[]) => void): void;
};

export const HEDERA_CHAIN_HEX = `0x${HEDERA_TESTNET_CHAIN_ID.toString(16)}`;

export function injectedProvider(): Eip1193 | null {
  if (typeof window === "undefined") return null;
  const p = (window as unknown as { ethereum?: Eip1193 }).ethereum;
  return p && typeof p.request === "function" ? p : null;
}

function toAddresses(v: unknown): Address[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string").map((x) => getAddress(x))
    : [];
}

export async function currentAccounts(p: Eip1193): Promise<Address[]> {
  return toAddresses(await p.request({ method: "eth_accounts" }));
}

export async function requestAccounts(p: Eip1193): Promise<Address[]> {
  return toAddresses(await p.request({ method: "eth_requestAccounts" }));
}

export async function currentChainId(p: Eip1193): Promise<number> {
  const v = await p.request({ method: "eth_chainId" });
  return typeof v === "string" ? Number.parseInt(v, 16) : Number(v);
}

const ADD_PARAMS = {
  chainId: HEDERA_CHAIN_HEX,
  chainName: "Hedera Testnet",
  // On the JSON-RPC wire HBAR has 18 decimals (weibars).
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: [RPC_URL],
  blockExplorerUrls: ["https://hashscan.io/testnet"],
};

function code(e: unknown): number | undefined {
  const c = (e as { code?: unknown })?.code;
  const inner = (e as { data?: { originalError?: { code?: unknown } } })?.data?.originalError?.code;
  return typeof c === "number" ? c : typeof inner === "number" ? inner : undefined;
}

/** Switches to Hedera testnet, adding it to the wallet first when it is unknown. */
export async function switchToHedera(p: Eip1193): Promise<void> {
  try {
    await p.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: HEDERA_CHAIN_HEX }],
    });
  } catch (e) {
    const c = code(e);
    const unknownChain =
      c === 4902 ||
      (c === -32603 && /unrecognized|unknown chain/i.test(String((e as Error).message)));
    if (!unknownChain) throw e;
    await p.request({ method: "wallet_addEthereumChain", params: [ADD_PARAMS] });
  }
}

export function walletClient(p: Eip1193, account: Address): WalletClient {
  return createWalletClient({ account, chain: HEDERA_CHAIN, transport: custom(p) });
}
