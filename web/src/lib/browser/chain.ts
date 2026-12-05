/**
 * Browser reads on Hedera testnet: vault owner facts, PQ digests, receipts and vault events.
 * Public RPC (hashio) and the mirror node only; no keys.
 */
import {
  createPublicClient,
  decodeEventLog,
  http,
  TransactionReceiptNotFoundError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { DEFAULT_MIRROR_URL, DEFAULT_RPC_URL, hederaTestnet } from "../chain/hedera";
import { vaultAbi } from "../chain/vault-abi";
import { expandedKeyHash, expandPublicKey } from "../mldsa-expand";
import type { PqAlg } from "../pq";
import type { TxEvent, TxEvidence } from "../../ui/verify";
import { decodeRevertData } from "../../ui/errors";

/** Fragments of contracts/out/MlDsaKeyStore.sol/MlDsaKeyStore.json. */
export const keyStoreAbi = [
  {
    type: "function",
    name: "keyHash",
    inputs: [],
    outputs: [{ name: "", type: "bytes32", internalType: "bytes32" }],
    stateMutability: "view",
  },
  {
    type: "function",
    name: "isSealed",
    inputs: [],
    outputs: [{ name: "", type: "bool", internalType: "bool" }],
    stateMutability: "view",
  },
] as const;

export const RPC_URL = process.env.NEXT_PUBLIC_HEDERA_RPC_URL || DEFAULT_RPC_URL;
export const MIRROR_URL = (process.env.NEXT_PUBLIC_HEDERA_MIRROR_URL || DEFAULT_MIRROR_URL).replace(
  /\/+$/,
  "",
);
export const HEDERA_CHAIN = hederaTestnet(RPC_URL);

let client: PublicClient | undefined;
export function hederaClient(): PublicClient {
  client ??= createPublicClient({
    chain: HEDERA_CHAIN,
    transport: http(RPC_URL, { retryCount: 2, timeout: 20_000 }),
  }) as PublicClient;
  return client;
}

export type OwnerFacts = {
  owner: Address;
  ownerPqKey: Address;
  keyHash: Hex;
  sealed: boolean;
  pqNonce: bigint;
};

export async function readOwnerFacts(vault: Address): Promise<OwnerFacts> {
  const c = hederaClient();
  const [owner, ownerPqKey, pqNonce] = await Promise.all([
    c.readContract({ address: vault, abi: vaultAbi, functionName: "owner" }),
    c.readContract({ address: vault, abi: vaultAbi, functionName: "ownerPqKey" }),
    c.readContract({ address: vault, abi: vaultAbi, functionName: "pqNonce" }),
  ]);
  const [keyHash, sealed] = await Promise.all([
    c.readContract({ address: ownerPqKey, abi: keyStoreAbi, functionName: "keyHash" }),
    c.readContract({ address: ownerPqKey, abi: keyStoreAbi, functionName: "isSealed" }),
  ]);
  return { owner, ownerPqKey, keyHash, sealed, pqNonce };
}

/** The hash the vault's key store was sealed with, for a raw ML-DSA public key. */
export function ownerKeyHash(alg: PqAlg, publicKey: Uint8Array): Hex {
  return expandedKeyHash(expandPublicKey(alg, publicKey));
}

function argsToStrings(args: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!args || typeof args !== "object") return out;
  for (const [k, v] of Object.entries(args as Record<string, unknown>)) {
    out[k] =
      typeof v === "bigint"
        ? v.toString()
        : typeof v === "object"
          ? JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))
          : String(v);
  }
  return out;
}

type EventArgs = {
  recordHash: Hex;
  tokenIn?: Address;
  tokenOut?: Address;
  amountIn?: bigint;
  trade?: { tokenIn: Address; tokenOut: Address; amountIn: bigint };
};

/**
 * Receipt + every Executed / Proposed event in it, decoded with the vault ABI whichever contract
 * emitted it (the caller checks the emitter against the vault the ENS name publishes).
 */
export async function txEvidence(hash: Hex): Promise<TxEvidence> {
  let receipt;
  try {
    receipt = await hederaClient().getTransactionReceipt({ hash });
  } catch (e) {
    if (e instanceof TransactionReceiptNotFoundError) return { found: false };
    throw e;
  }
  const events: TxEvent[] = [];
  for (const log of receipt.logs) {
    try {
      const d = decodeEventLog({ abi: vaultAbi, data: log.data, topics: log.topics });
      if (d.eventName !== "Executed" && d.eventName !== "Proposed") continue;
      const args = d.args as EventArgs;
      const t = d.eventName === "Executed" ? args : args.trade;
      events.push({
        name: d.eventName,
        address: log.address,
        recordHash: args.recordHash,
        ...(t?.tokenIn && t.tokenOut && t.amountIn !== undefined
          ? { trade: { tokenIn: t.tokenIn, tokenOut: t.tokenOut, amountIn: t.amountIn.toString() } }
          : {}),
        args: argsToStrings(d.args),
      });
    } catch {
      // not an Executed / Proposed event
    }
  }
  return { found: true, status: receipt.status, from: receipt.from, to: receipt.to, events };
}

/** Whether an HCS topic exists (the mirror node answers 404 for one that does not). */
export async function topicExists(topicId: string): Promise<boolean> {
  const res = await fetch(`${MIRROR_URL}/api/v1/topics/${encodeURIComponent(topicId)}`, {
    headers: { accept: "application/json" },
  });
  if (res.status === 404 || res.status === 400) return false;
  if (!res.ok) throw new Error(`mirror node HTTP ${res.status} for topic ${topicId}`);
  return true;
}

/** Why a transaction reverted, from the mirror node's `error_message`, in words. */
export async function revertReason(hash: Hex): Promise<string | null> {
  try {
    const res = await fetch(`${MIRROR_URL}/api/v1/contracts/results/${hash}`, {
      headers: { accept: "application/json" },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { error_message?: string | null; result?: string };
    return (
      decodeRevertData(body.error_message) ??
      (body.result && body.result !== "SUCCESS" ? body.result : null)
    );
  } catch {
    return null;
  }
}
