/**
 * Owner actions on the vault: sign the vault's digest with the owner's ML-DSA key, then send the
 * call from the owner's wallet. Two keys, two signatures: the wallet's ECDSA signature authorises the
 * Hedera transaction, the ML-DSA signature is checked by the vault itself.
 */
import {
  bytesToHex,
  encodeFunctionData,
  hexToBytes,
  numberToHex,
  type Address,
  type Hex,
} from "viem";
import { HEDERA_TESTNET_CHAIN_ID } from "../chain/hedera";
import { vaultAbi } from "../chain/vault-abi";
import type { DigestContext } from "../../ui/digest";
import { sign, verify } from "../pq";
import { hederaClient, revertReason } from "./chain";
import type { OwnerKey } from "./key-crypto";
import { currentChainId, type Eip1193 } from "./wallet";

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

export class DigestMismatchError extends Error {
  override name = "DigestMismatchError";
  constructor(
    readonly fromVault: Hex,
    readonly fromPage: Hex,
  ) {
    super(
      "The vault's digest does not match the action shown on this page, so nothing was signed. Reload the page; if it persists, do not approve.",
    );
  }
}

/**
 * Reads the vault's digest and nonce, rebuilds the digest from what the page shows, and returns it
 * only when the two agree. Retries once in case the nonce moved between the two reads.
 */
export async function readCheckedDigest(
  vault: Address,
  read: DigestRead,
  expected: (ctx: DigestContext) => Hex,
): Promise<{ digest: Hex; nonce: bigint }> {
  const c = hederaClient();
  let last: DigestMismatchError | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const [digest, nonce] = await Promise.all([
      readDigest(vault, read),
      c.readContract({ address: vault, abi: vaultAbi, functionName: "pqNonce" }) as Promise<bigint>,
    ]);
    const local = expected({ chainId: BigInt(HEDERA_TESTNET_CHAIN_ID), vault, nonce });
    if (local.toLowerCase() === digest.toLowerCase()) return { digest, nonce };
    last = new DigestMismatchError(digest, local);
  }
  throw last!;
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
  // Sent straight through the provider: viem's sendTransaction retries a refused request as
  // `wallet_sendTransaction`, and the wallet's answer to that hides the real reason.
  const chainId = await currentChainId(args.provider);
  if (chainId !== HEDERA_TESTNET_CHAIN_ID)
    throw new Error("The wallet is not on Hedera testnet. Switch network and try again.");
  const data = encodeFunctionData({
    abi: vaultAbi,
    functionName: args.call.functionName,
    args: args.call.args,
  } as Parameters<typeof encodeFunctionData>[0]);
  const hash = (await args.provider.request({
    method: "eth_sendTransaction",
    params: [{ from: args.account, to: args.vault, data, gas: numberToHex(args.gas) }],
  })) as Hex;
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
