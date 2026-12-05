/**
 * ENS record keys and encodings used by Lattice.
 *
 * Standards: ENSIP-11 (EVM coin types), ENSIP-25 (agent registration), ENSIP-26
 * (agent endpoints), ENSIP-28 (name-owned accounts), ENSIP-31 (payment preference).
 * `pq-key[...]` and `agent-log` are project-defined keys, not ENSIPs.
 */
import { encodeAbiParameters, isAddress, isHex, stringToBytes, type Hex } from "viem";
import { normalize } from "viem/ens";
import { decodeEvm, encodeEvm, splitConcatenated } from "./erc7930";
import type { PqAlg } from "./pq";

export class EnsipError extends Error {
  override name = "EnsipError";
}

// ---------------------------------------------------------------- ENSIP-25 / ENSIP-26

/** `agent-registration[<erc7930 hex, lowercase, 0x>][<agentId>]`; the record value should be "1". */
export function agentRegistrationKey(
  registry7930Hex: `0x${string}` | string,
  agentId: string | bigint,
): string {
  decodeEvm(registry7930Hex); // validates: well-formed EVM interoperable address
  const reg = registry7930Hex.toLowerCase();
  let id: string;
  if (typeof agentId === "bigint") {
    if (agentId < BigInt(0)) throw new EnsipError("agent id must be non-negative");
    id = agentId.toString(10);
  } else if (typeof agentId === "string") {
    id = agentId;
  } else {
    throw new EnsipError("agent id must be a string or bigint");
  }
  if (id.length === 0) throw new EnsipError("agent id must not be empty");
  if (/[[\]]/.test(id)) throw new EnsipError("agent id must not contain [ or ]");
  return `agent-registration[${reg}][${id}]`;
}

export const AGENT_CONTEXT_RECORD = "agent-context";

/** `agent-endpoint[<protocol>]` (ENSIP-26), e.g. web, mcp, a2a. */
export function agentEndpointKey(protocol: string): string {
  if (typeof protocol !== "string" || protocol.length === 0 || /[[\]]/.test(protocol)) {
    throw new EnsipError("protocol must be a non-empty string without [ or ]");
  }
  return `agent-endpoint[${protocol}]`;
}

// ---------------------------------------------------------------- ENSIP-11

const MSB = BigInt(0x80000000);

/**
 * ENSIP-11 coin type: `0x80000000 | chainId`. Hedera testnet 296 -> 2147483944.
 * Note: Ethereum mainnet addresses keep the SLIP-44 coin type 60 (ENSIP-9); this
 * function applies the formula literally and does not special-case chain 1.
 */
export function evmCoinType(chainId: number | bigint): bigint {
  const id = BigInt(chainIdDec(chainId));
  if (id >= MSB) throw new EnsipError("chain id must be in [0, 2^31)");
  return MSB | id;
}

// ---------------------------------------------------------------- ENSIP-28

function chainIdDec(chainId: number | bigint): string {
  const id =
    typeof chainId === "bigint" ? chainId : Number.isSafeInteger(chainId) ? BigInt(chainId) : null;
  if (id === null || id < BigInt(0)) throw new EnsipError(`invalid chain id: ${String(chainId)}`);
  return id.toString(10);
}

function lowerAddress(a: string): `0x${string}` {
  if (!isAddress(a, { strict: false })) throw new EnsipError(`invalid address: ${a}`);
  return a.toLowerCase() as `0x${string}`;
}

/** `accounts[<chain id base 10>]` */
export function accountsKey(chainId: number | bigint): string {
  return `accounts[${chainIdDec(chainId)}]`;
}

export const ACCOUNTS_CHAINS_RECORD = "accounts-chains";

/** `accounts[<chain id>][<0x lowercase address>]` */
export function accountProofKey(chainId: number | bigint, account: `0x${string}` | string): string {
  return `accounts[${chainIdDec(chainId)}][${lowerAddress(account)}]`;
}

/** abi.encode(address, address, ...): consecutive 32-byte words, not a dynamic array. */
export function encodeAccounts(addresses: readonly `0x${string}`[]): Hex {
  if (addresses.length === 0) return "0x";
  const addrs = addresses.map(lowerAddress);
  return encodeAbiParameters(
    addrs.map(() => ({ type: "address" as const })),
    addrs,
  );
}

/** abi.encode(uint256, uint256, ...) for the `accounts-chains` record. */
export function encodeAccountsChains(chainIds: readonly (number | bigint)[]): Hex {
  if (chainIds.length === 0) return "0x";
  const ids = chainIds.map((c) => BigInt(chainIdDec(c)));
  return encodeAbiParameters(
    ids.map(() => ({ type: "uint256" as const })),
    ids,
  );
}

export const CONSENT_TYPES = {
  Consent: [
    { name: "node", type: "bytes32" },
    { name: "accountChainId", type: "uint256" },
    { name: "account", type: "address" },
    { name: "expiresAt", type: "uint256" },
  ],
} as const;

export const CONSENT_DOMAIN_NAME = "ENS Name Owned Accounts";

/** EIP-712 typed data the account signs to consent to being listed under `node`. No verifyingContract. */
export function consentTypedData(args: {
  node: `0x${string}`;
  nameChainId: number;
  accountChainId: number | bigint;
  account: `0x${string}`;
  expiresAt: number | bigint;
}) {
  if (!isHex(args.node) || args.node.length !== 66) throw new EnsipError("node must be bytes32");
  if (!Number.isSafeInteger(args.nameChainId) || args.nameChainId < 1)
    throw new EnsipError("invalid name chain id");
  return {
    domain: { name: CONSENT_DOMAIN_NAME, version: "1", chainId: args.nameChainId },
    types: CONSENT_TYPES,
    primaryType: "Consent" as const,
    message: {
      node: args.node,
      accountChainId: BigInt(chainIdDec(args.accountChainId)),
      account: lowerAddress(args.account),
      expiresAt: BigInt(args.expiresAt),
    },
  };
}

/** abi.encode(uint256 expiresAt, bytes signature) for `accounts[<id>][<account>]`. */
export function encodeAccountProof(expiresAt: number | bigint, signature: Hex): Hex {
  if (!isHex(signature)) throw new EnsipError("signature must be hex");
  return encodeAbiParameters(
    [{ type: "uint256" }, { type: "bytes" }],
    [BigInt(expiresAt), signature],
  );
}

// ---------------------------------------------------------------- ENSIP-31

export const PAYMENT_PREFERENCE_RECORD = "payment-preference";

export type PaymentEntry = { chainId: number; token?: `0x${string}` };

/** Concatenated ERC-7930 addresses; an entry without a token means the chain's native asset. */
export function encodePaymentPreference(entries: readonly PaymentEntry[]): Hex {
  return `0x${entries.map((e) => encodeEvm(e.chainId, e.token).slice(2)).join("")}`;
}

export function decodePaymentPreference(hex: Hex | string): PaymentEntry[] {
  return splitConcatenated(hex).map((e) => {
    if (e.chainId > BigInt(Number.MAX_SAFE_INTEGER)) throw new EnsipError("chain id too large");
    const entry: PaymentEntry = { chainId: Number(e.chainId) };
    if (e.address) entry.token = e.address;
    return entry;
  });
}

// ---------------------------------------------------------------- project-defined keys (not ENSIPs)

/** Data record holding the raw ML-DSA public key, e.g. `pq-key[ml-dsa-65]`. Project-defined. */
export const PQ_KEY_RECORD = (alg: PqAlg): string => `pq-key[${alg.toLowerCase()}]`;

/** Text record pointing at the agent's HCS decision log. Project-defined. */
export const AGENT_LOG_RECORD = "agent-log";

export type HederaNetwork = "testnet" | "mainnet";

const TOPIC_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const POINTER_RE = /^hedera:(testnet|mainnet):((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))$/;

/** `hedera:testnet:0.0.123` */
export function formatLogPointer(network: HederaNetwork, topicId: string): string {
  if (network !== "testnet" && network !== "mainnet")
    throw new EnsipError(`unknown network: ${String(network)}`);
  if (!TOPIC_RE.test(topicId)) throw new EnsipError(`invalid topic id: ${topicId}`);
  return `hedera:${network}:${topicId}`;
}

export function parseLogPointer(value: string): { network: HederaNetwork; topicId: string } {
  const m = POINTER_RE.exec(typeof value === "string" ? value : "");
  if (!m) throw new EnsipError(`invalid agent-log value: ${String(value)}`);
  return { network: m[1] as HederaNetwork, topicId: m[2] };
}

// ---------------------------------------------------------------- DNS wire format

/**
 * ENS-normalize `name`, then DNS wire format: each label as <len><utf8 bytes>, then 0x00.
 * Labels must be 1..255 bytes (ENS limit for wire-encoded names; no hashed-label fallback).
 * The empty name encodes the root as 0x00.
 */
export function dnsEncodeName(name: string): `0x${string}` {
  const norm = normalize(name);
  if (norm === "") return "0x00";
  let out = "";
  for (const label of norm.split(".")) {
    const bytes = stringToBytes(label);
    if (bytes.length === 0) throw new EnsipError("empty label");
    if (bytes.length > 255) throw new EnsipError("label longer than 255 bytes");
    out += bytes.length.toString(16).padStart(2, "0");
    for (const b of bytes) out += b.toString(16).padStart(2, "0");
  }
  return `0x${out}00`;
}
