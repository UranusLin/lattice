/**
 * Act: send `rebalance` / `propose` to the vault from the agent's ECDSA key.
 * Simulate first (named custom errors come back from eth_call), then send with an explicit gas
 * limit (Hedera refunds unused gas), then wait for the receipt. The agent never sends value.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  createWalletClient,
  decodeErrorResult,
  http,
  parseEventLogs,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { vaultAbi } from "../lib/chain/abis";
import { hederaTestnet } from "../lib/chain/hedera";
import type { Trade } from "./feeds";

export type ActResult = {
  hash?: Hex;
  status: "success" | "reverted" | "failed";
  proposalId?: bigint;
  /** Custom error name (e.g. "OverDailyLimit") or a short message. */
  error?: string;
};

export interface Actor {
  rebalance(trade: Trade, recordHash: Hex): Promise<ActResult>;
  propose(trade: Trade, recordHash: Hex): Promise<ActResult>;
}

/** Hedera returns network status reverts as ASCII bytes (e.g. "INVALID_ACCOUNT_ID"). */
function asciiStatus(data: string | undefined): string | null {
  if (!data || !/^0x([0-9a-fA-F]{2})+$/.test(data)) return null;
  const bytes = data
    .slice(2)
    .match(/../g)!
    .map((b) => parseInt(b, 16));
  if (!bytes.every((b) => (b >= 0x41 && b <= 0x5a) || b === 0x5f || (b >= 0x30 && b <= 0x39)))
    return null;
  return String.fromCharCode(...bytes);
}

function decodeVaultError(data: string | undefined): string | null {
  if (!data || !/^0x[0-9a-fA-F]{8,}$/.test(data)) return null;
  try {
    return decodeErrorResult({ abi: vaultAbi, data: data as Hex }).errorName;
  } catch {
    return asciiStatus(data);
  }
}

/** Best-effort name of a vault revert from any viem error. */
export function revertName(err: unknown): string {
  if (err instanceof BaseError) {
    const reverted = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (reverted instanceof ContractFunctionRevertedError) {
      if (reverted.data?.errorName) return reverted.data.errorName;
      const fromRaw = decodeVaultError(reverted.raw);
      if (fromRaw) return fromRaw;
      if (reverted.reason) return reverted.reason;
    }
    // Some relays put the revert data on the RPC error instead (Hashio: code 3, error.data).
    const withData = err.walk((e) => typeof (e as { data?: unknown }).data === "string") as {
      data?: string;
    } | null;
    const fromData = decodeVaultError(withData?.data);
    if (fromData) return fromData;
    return err.shortMessage.slice(0, 200);
  }
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}

function gasLimit(name: string, fallback: bigint): bigint {
  const v = process.env[name];
  return v && /^[0-9]+$/.test(v) ? BigInt(v) : fallback;
}

export function vaultActor(opts: { client: PublicClient; vault: Address; privateKey: Hex }): Actor {
  const account = privateKeyToAccount(opts.privateKey);
  const wallet = createWalletClient({ account, chain: hederaTestnet(), transport: http() });

  async function send(
    functionName: "rebalance" | "propose",
    trade: Trade,
    recordHash: Hex,
    gas: bigint,
  ): Promise<ActResult> {
    const args = [trade, recordHash] as const;
    let request;
    try {
      ({ request } = await opts.client.simulateContract({
        account,
        address: opts.vault,
        abi: vaultAbi,
        functionName,
        args,
      }));
    } catch (e) {
      return { status: "failed", error: revertName(e) };
    }
    let hash: Hex;
    try {
      hash = await wallet.writeContract({ ...request, gas });
    } catch (e) {
      return { status: "failed", error: revertName(e) };
    }
    try {
      const receipt = await opts.client.waitForTransactionReceipt({ hash, timeout: 60_000 });
      if (receipt.status !== "success")
        return { hash, status: "reverted", error: "reverted on-chain" };
      let proposalId: bigint | undefined;
      if (functionName === "propose") {
        const logs = parseEventLogs({ abi: vaultAbi, eventName: "Proposed", logs: receipt.logs });
        proposalId = logs[0]?.args.id;
      }
      return { hash, status: "success", ...(proposalId !== undefined ? { proposalId } : {}) };
    } catch (e) {
      return { hash, status: "failed", error: `receipt: ${revertName(e)}` };
    }
  }

  return {
    rebalance: (t, h) => send("rebalance", t, h, gasLimit("AGENT_GAS_REBALANCE", 3_000_000n)),
    propose: (t, h) => send("propose", t, h, gasLimit("AGENT_GAS_PROPOSE", 400_000n)),
  };
}

/** Brief-named helpers over `vaultActor`. */
export function sendRebalance(actor: Actor, trade: Trade, recordHash: Hex): Promise<ActResult> {
  return actor.rebalance(trade, recordHash);
}

export function sendPropose(actor: Actor, trade: Trade, recordHash: Hex): Promise<ActResult> {
  return actor.propose(trade, recordHash);
}
