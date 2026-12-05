/**
 * Owner actions on the vault: sign the vault's digest with the owner's ML-DSA key, then send the
 * call from the owner's wallet. Two keys, two signatures: the wallet's ECDSA signature authorises the
 * Hedera transaction, the ML-DSA signature is checked by the vault itself.
 */
import { bytesToHex, hexToBytes, type Address, type Hex } from "viem";
import { vaultAbi } from "../chain/vault-abi";
import { sign, verify } from "../pq";
import { hederaClient, revertReason } from "./chain";
import type { OwnerKey } from "./key-crypto";
import { walletClient, type Eip1193 } from "./wallet";

/** Measured use of approve with the ML-DSA-65 verifier is about 1.6M gas. */
export const PQ_CALL_GAS = 2_200_000n;
export const PLAIN_CALL_GAS = 300_000n;

/** Signs the 32 raw digest bytes (pure ML-DSA, empty context) and checks the signature locally. */
export function signDigest(key: OwnerKey, digest: Hex): Hex {
  const msg = hexToBytes(digest);
  if (msg.length !== 32) throw new Error("The vault digest must be 32 bytes.");
  const sig = sign(key.alg, key.secretKey, msg);
  if (!verify(key.alg, key.publicKey, msg, sig))
    throw new Error("The signature did not verify locally; nothing was sent.");
  return bytesToHex(sig);
}

export type VaultWrite =
  | { functionName: "approve"; args: readonly [bigint, Hex] }
  | { functionName: "reject"; args: readonly [bigint] }
  | { functionName: "pause"; args: readonly [] }
  | { functionName: "unpause"; args: readonly [Hex] }
  | {
      functionName: "setPolicy";
      args: readonly [
        { maxPerTrade: bigint; dailyLimit: bigint; maxSlippageBps: number; cooldown: number },
        Hex,
      ];
    };

export type DigestRead =
  | { functionName: "approveDigest"; args: readonly [bigint] }
  | { functionName: "unpauseDigest"; args: readonly [] }
  | {
      functionName: "setPolicyDigest";
      args: readonly [
        { maxPerTrade: bigint; dailyLimit: bigint; maxSlippageBps: number; cooldown: number },
      ];
    };

export async function readDigest(vault: Address, read: DigestRead): Promise<Hex> {
  return hederaClient().readContract({ address: vault, abi: vaultAbi, ...read } as Parameters<
    ReturnType<typeof hederaClient>["readContract"]
  >[0]) as Promise<Hex>;
}

export type SendResult = { hash: Hex; status: "success" | "reverted"; reason?: string | null };

/**
 * Simulates first (so a refusal is explained before the wallet opens), then sends from the wallet
 * with an explicit gas limit, then waits for the receipt.
 */
export async function sendVaultCall(args: {
  provider: Eip1193;
  account: Address;
  vault: Address;
  call: VaultWrite;
  gas: bigint;
  onSimulated?: () => void;
  onSent?: (hash: Hex) => void;
}): Promise<SendResult> {
  const pub = hederaClient();
  const base = {
    address: args.vault,
    abi: vaultAbi,
    functionName: args.call.functionName,
    args: args.call.args,
    account: args.account,
    gas: args.gas,
  } as const;
  await pub.simulateContract(base as Parameters<typeof pub.simulateContract>[0]);
  args.onSimulated?.();
  const wallet = walletClient(args.provider, args.account);
  const hash = await wallet.writeContract({ ...base, chain: wallet.chain } as Parameters<
    typeof wallet.writeContract
  >[0]);
  args.onSent?.(hash);
  const receipt = await pub.waitForTransactionReceipt({
    hash,
    timeout: 120_000,
    pollingInterval: 2_000,
  });
  if (receipt.status === "reverted")
    return { hash, status: "reverted", reason: await revertReason(hash) };
  return { hash, status: "success" };
}
