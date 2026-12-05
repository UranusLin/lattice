/**
 * Pure decoders for the records Lattice reads back, and ENSIP-28 proof verification for EOAs.
 */
import {
  decodeAbiParameters,
  getAddress,
  hexToBytes,
  isHex,
  recoverTypedDataAddress,
  type Address,
  type Hex,
} from "viem";
import { consentTypedData } from "../ensip";
import { PQ_SIZES, type PqAlg } from "../pq";

export class EnsDecodeError extends Error {
  override name = "EnsDecodeError";
}

const isEmpty = (v: Hex | null | undefined): v is null | undefined | "0x" => !v || v === "0x";

/** ENSIP-28 `accounts[<id>]`: consecutive 32-byte words, address in the low 20 bytes, high 12 bytes zero. */
export function decodeAccounts(value: Hex | null | undefined): Address[] {
  if (isEmpty(value)) return [];
  if (!isHex(value) || (value.length - 2) % 64 !== 0)
    throw new EnsDecodeError("accounts value is not a whole number of 32-byte words");
  const out: Address[] = [];
  for (let i = 2; i < value.length; i += 64) {
    const word = value.slice(i, i + 64);
    if (!/^0{24}/.test(word)) throw new EnsDecodeError("accounts word has non-zero high bytes");
    out.push(getAddress(`0x${word.slice(24)}`));
  }
  return out;
}

/** ENSIP-28 `accounts-chains`: abi.encode(uint256, uint256, ...). */
export function decodeAccountsChains(value: Hex | null | undefined): bigint[] {
  if (isEmpty(value)) return [];
  if (!isHex(value) || (value.length - 2) % 64 !== 0)
    throw new EnsDecodeError("accounts-chains value is not a whole number of 32-byte words");
  const out: bigint[] = [];
  for (let i = 2; i < value.length; i += 64) out.push(BigInt(`0x${value.slice(i, i + 64)}`));
  return out;
}

export type AccountProof = { expiresAt: bigint; signature: Hex };

/** ENSIP-28 `accounts[<id>][<account>]`: abi.encode(uint256 expiresAt, bytes signature). Empty -> null. */
export function decodeAccountProof(value: Hex | null | undefined): AccountProof | null {
  if (isEmpty(value)) return null;
  const [expiresAt, signature] = decodeAbiParameters(
    [{ type: "uint256" }, { type: "bytes" }],
    value,
  );
  return { expiresAt, signature };
}

/** Raw ML-DSA public key from a `pq-key[<alg>]` data record; the length must match the algorithm. */
export function decodePqKey(
  alg: PqAlg,
  value: Hex | null | undefined,
): { alg: PqAlg; publicKey: Uint8Array } | null {
  if (isEmpty(value)) return null;
  const publicKey = hexToBytes(value);
  if (publicKey.length !== PQ_SIZES[alg].publicKey) {
    throw new EnsDecodeError(
      `${alg} public key must be ${PQ_SIZES[alg].publicKey} bytes, got ${publicKey.length}`,
    );
  }
  return { alg, publicKey };
}

const TWO_YEARS = BigInt(2 * 365 * 24 * 60 * 60 + 24 * 60 * 60); // 731 days: covers a leap day

export type ConsentCheck =
  | { valid: true; signer: Address; expiresAt: bigint }
  | { valid: false; reason: string; signer?: Address; expiresAt?: bigint };

/**
 * ENSIP-28 verification steps 3-4 for an EOA account (ecrecover branch). The caller must already know
 * the account has no code on its chain; contract accounts need ERC-1271 on that chain and are not
 * handled here. `now` is a Unix time in seconds.
 */
export async function verifyConsentProof(args: {
  node: Hex;
  nameChainId: number;
  accountChainId: number | bigint;
  account: Address;
  proof: AccountProof | null;
  now: bigint;
}): Promise<ConsentCheck> {
  const { proof, now } = args;
  if (!proof) return { valid: false, reason: "no proof record" };
  const { expiresAt, signature } = proof;
  if (expiresAt === BigInt(0)) return { valid: false, reason: "expiresAt is zero", expiresAt };
  if (isEmpty(signature)) return { valid: false, reason: "empty signature", expiresAt };
  if (now >= expiresAt) return { valid: false, reason: "proof expired", expiresAt };
  if (expiresAt - now > TWO_YEARS)
    return { valid: false, reason: "expiresAt more than two years ahead", expiresAt };
  let signer: Address;
  try {
    signer = await recoverTypedDataAddress({
      ...consentTypedData({
        node: args.node,
        nameChainId: args.nameChainId,
        accountChainId: args.accountChainId,
        account: args.account,
        expiresAt,
      }),
      signature,
    });
  } catch (e) {
    return {
      valid: false,
      reason: `signature does not recover: ${(e as Error).message.split("\n")[0]}`,
      expiresAt,
    };
  }
  if (signer === "0x0000000000000000000000000000000000000000")
    return { valid: false, reason: "recovered zero address", expiresAt };
  if (signer.toLowerCase() !== args.account.toLowerCase())
    return { valid: false, reason: "signer is not the account", signer, expiresAt };
  return { valid: true, signer, expiresAt };
}
