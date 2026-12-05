/**
 * Pure builders for the ENSv2 write paths: proxy salts and addresses, initializer data, record setter
 * calldata and setter-role calldata. No I/O; shared by the scripts and the tests.
 */
import {
  concat,
  encodeAbiParameters,
  encodeFunctionData,
  getAddress,
  getCreate2Address,
  isAddress,
  keccak256,
  namehash,
  stringToHex,
  type Address,
  type Hex,
} from "viem";
import { normalize } from "viem/ens";
import { decodeEvm } from "../erc7930";
import {
  ACCOUNTS_CHAINS_RECORD,
  AGENT_CONTEXT_RECORD,
  AGENT_LOG_RECORD,
  PAYMENT_PREFERENCE_RECORD,
  PQ_KEY_RECORD,
  accountProofKey,
  accountsKey,
  agentEndpointKey,
  agentRegistrationKey,
  dnsEncodeName,
  encodeAccountProof,
  encodeAccounts,
  encodeAccountsChains,
  encodePaymentPreference,
  evmCoinType,
  formatLogPointer,
  type HederaNetwork,
  type PaymentEntry,
} from "../ensip";
import type { PqAlg } from "../pq";
import { ALL_ROLES, permissionedResolverAbi, userRegistryAbi } from "./contracts";

export class EnsBuildError extends Error {
  override name = "EnsBuildError";
}

// ---------------------------------------------------------------- proxies (VerifiableFactory)

/** keccak256(abi.encode(keccak256("OwnedResolver"), owner, version)), docs "Verifiable Factory". */
export function ownedResolverSalt(owner: Address, version: bigint): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }],
        [keccak256(stringToHex("OwnedResolver")), owner, version],
      ),
    ),
  );
}

/** keccak256(abi.encode(keccak256("UserRegistry"), namehash(name), version)), docs "Verifiable Factory". */
export function userRegistrySalt(name: string, version: bigint): bigint {
  return BigInt(
    keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }],
        [keccak256(stringToHex("UserRegistry")), namehash(normalize(name)), version],
      ),
    ),
  );
}

/**
 * Per-agent resolver salt version. The canonical owner resolver uses version 0; each agent subname
 * gets its own Permissioned Resolver (roles are per resolver instance, not per name), so its version
 * is the namehash of the agent name: deterministic, and distinct per agent for the same deployer.
 */
export function agentResolverVersion(agentName: string): bigint {
  return BigInt(namehash(normalize(agentName)));
}

/** Off-chain CREATE2 prediction, formula from the docs. The scripts cross-check it with predictProxyAddress(). */
export function predictProxyAddress(args: {
  factory: Address;
  proxyLogic: Address;
  deployer: Address;
  salt: bigint;
}): Address {
  const outerSalt = keccak256(
    encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [args.deployer, args.salt]),
  );
  const initCode = concat([
    "0x3d604d80600a3d3981f3363d3d373d3d3d363d73",
    args.proxyLogic,
    "0x5af43d82803e903d91602b57fd5bf3",
    outerSalt,
  ]);
  return getCreate2Address({
    from: args.factory,
    salt: outerSalt,
    bytecodeHash: keccak256(initCode),
  });
}

/** PermissionedResolver.initialize([{owner, ALL_ROLES}], calls) */
export function resolverInitData(owner: Address, calls: readonly Hex[] = []): Hex {
  return encodeFunctionData({
    abi: permissionedResolverAbi,
    functionName: "initialize",
    args: [[{ account: owner, roleBitmap: ALL_ROLES }], calls],
  });
}

/** UserRegistry.initialize([{owner, ALL_ROLES}]) */
export function userRegistryInitData(owner: Address): Hex {
  return encodeFunctionData({
    abi: userRegistryAbi,
    functionName: "initialize",
    args: [[{ account: owner, roleBitmap: ALL_ROLES }]],
  });
}

// ---------------------------------------------------------------- names

export type SplitName = { name: string; label: string; parent: string };

/** Normalize and split `a.b.eth` into its first label and parent. */
export function splitName(name: string): SplitName {
  const norm = normalize(name);
  const i = norm.indexOf(".");
  if (i <= 0) throw new EnsBuildError(`not a subname: ${name}`);
  return { name: norm, label: norm.slice(0, i), parent: norm.slice(i + 1) };
}

/** A `.eth` second-level label: one label, no dots, normalized. */
export function ethLabel(label: string): string {
  const norm = normalize(label.endsWith(".eth") ? label.slice(0, -4) : label);
  if (norm.length === 0 || norm.includes("."))
    throw new EnsBuildError(`invalid .eth label: ${label}`);
  return norm;
}

// ---------------------------------------------------------------- records

export type RecordSpec =
  | { kind: "text"; key: string; value: string }
  | { kind: "addr"; coinType: bigint; value: Hex }
  | { kind: "data"; key: string; value: Hex };

/** Human label for a record, e.g. `text agent-context`, `addr 60`. */
export function recordLabel(r: RecordSpec): string {
  return r.kind === "addr" ? `addr ${r.coinType}` : `${r.kind} ${r.key}`;
}

/** Calldata of the Permissioned Resolver setter for `record` on `name` (DNS-encoded with dnsEncodeName). */
export function setRecordCall(name: string, record: RecordSpec): Hex {
  const dns = dnsEncodeName(name);
  switch (record.kind) {
    case "text":
      return encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [dns, record.key, record.value],
      });
    case "addr":
      return encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setAddress",
        args: [dns, record.coinType, record.value],
      });
    case "data":
      return encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setData",
        args: [dns, record.key, record.value],
      });
  }
}

/**
 * The `setter` argument of grantSetterRoles: an encoded setter call where only the selector and the
 * argument (text/data key, coin type) matter. Name and value are left empty, as in the docs example.
 */
export function setterFor(
  record: { kind: "text" | "data"; key: string } | { kind: "addr"; coinType: bigint },
): Hex {
  if (record.kind === "addr") {
    return encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "setAddress",
      args: ["0x", record.coinType, "0x"],
    });
  }
  return record.kind === "text"
    ? encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: ["0x", record.key, ""],
      })
    : encodeFunctionData({
        abi: permissionedResolverAbi,
        functionName: "setData",
        args: ["0x", record.key, "0x"],
      });
}

/** Resource id of a text/data key on the Permissioned Resolver: uint256(keccak256(bytes(key))). */
export function keyResource(key: string): bigint {
  return BigInt(keccak256(stringToHex(key)));
}

/** Project-defined helper text record so readers can find the ENSIP-25 key (which cannot be enumerated). */
export const AGENT_REGISTRY_HINT_RECORD = "agent-registry";

/** `<registry7930>:<agentId>` */
export function formatRegistryHint(registry7930: Hex | string, agentId: string | bigint): string {
  decodeEvm(registry7930);
  const id = String(agentId);
  if (!/^\d+$/.test(id)) throw new EnsBuildError(`agent id must be decimal: ${id}`);
  return `${registry7930.toLowerCase()}:${id}`;
}

export function parseRegistryHint(value: string): { registry7930: Hex; agentId: string } | null {
  const m = /^(0x[0-9a-fA-F]+):(\d+)$/.exec(value.trim());
  if (!m) return null;
  try {
    decodeEvm(m[1]);
  } catch {
    return null;
  }
  return { registry7930: m[1].toLowerCase() as Hex, agentId: m[2] };
}

export const HEDERA_TESTNET_CHAIN_ID = 296;
export const ETH_COIN_TYPE = BigInt(60);

/** Project-defined text record: the agent's vault as a CAIP-10 account id, `eip155:296:<address>`. */
export const AGENT_VAULT_RECORD = "agent-vault";

/** `eip155:<chainId>:<checksummed address>` (CAIP-10). */
export function formatCaip10(chainId: number, address: Address | string): string {
  if (!Number.isSafeInteger(chainId) || chainId < 1)
    throw new EnsBuildError(`invalid chain id: ${chainId}`);
  if (!isAddress(address, { strict: false }))
    throw new EnsBuildError(`invalid address: ${address}`);
  return `eip155:${chainId}:${getAddress(address)}`;
}

const CAIP10_EIP155 = /^eip155:([1-9][0-9]{0,15}):(0x[0-9a-fA-F]{40})$/;

/**
 * Strict CAIP-10 parser for EVM accounts: `eip155:<decimal chain id, no leading zeros>:<0x + 40 hex>`.
 * Mixed-case addresses must carry a valid EIP-55 checksum. No surrounding whitespace. Returns null
 * for anything else.
 */
export function parseCaip10(value: string): { chainId: number; address: Address } | null {
  if (typeof value !== "string") return null;
  const m = CAIP10_EIP155.exec(value);
  if (!m) return null;
  const chainId = Number(m[1]);
  if (!Number.isSafeInteger(chainId)) return null;
  const hex = m[2].slice(2);
  const mixed = hex !== hex.toLowerCase() && hex !== hex.toUpperCase();
  if (mixed && !isAddress(m[2], { strict: true })) return null;
  return { chainId, address: getAddress(m[2]) };
}

/**
 * Text records the owner delegates to the agent (ens-delegate). ens-records writes them only when they
 * are empty on chain, so it does not overwrite what the agent wrote with its own role.
 */
export const DELEGATED_TEXT_KEYS: readonly string[] = [
  AGENT_CONTEXT_RECORD,
  agentEndpointKey("web"),
];

export type AgentRecordInput = {
  agentAddress: Address;
  context: string;
  webEndpoint: string;
  /** Written only when an MCP endpoint is actually served. */
  mcpEndpoint?: string;
  log: { network: HederaNetwork; topicId: string };
  /** Vault on Hedera testnet, written as `agent-vault` = `eip155:296:<address>`. */
  vault?: Address;
  /** ERC-8004 registration (ENSIP-25); omitted until the agent is registered. */
  registration?: { registry7930: Hex; agentId: string };
  /** ENSIP-28 proof signed by the agent key (see ens-consent). */
  consent?: { expiresAt: bigint; signature: Hex };
  payment: readonly PaymentEntry[];
  pqKey: { alg: PqAlg; publicKey: Uint8Array };
};

/** The full, ordered record set Lattice writes on an agent name (spec 5.3). */
export function agentRecords(input: AgentRecordInput): RecordSpec[] {
  const addr = input.agentAddress.toLowerCase() as Hex;
  const records: RecordSpec[] = [
    { kind: "addr", coinType: ETH_COIN_TYPE, value: addr },
    { kind: "addr", coinType: evmCoinType(HEDERA_TESTNET_CHAIN_ID), value: addr },
    { kind: "text", key: AGENT_CONTEXT_RECORD, value: input.context },
    { kind: "text", key: agentEndpointKey("web"), value: input.webEndpoint },
  ];
  if (input.mcpEndpoint)
    records.push({ kind: "text", key: agentEndpointKey("mcp"), value: input.mcpEndpoint });
  records.push({
    kind: "text",
    key: AGENT_LOG_RECORD,
    value: formatLogPointer(input.log.network, input.log.topicId),
  });
  if (input.vault)
    records.push({
      kind: "text",
      key: AGENT_VAULT_RECORD,
      value: formatCaip10(HEDERA_TESTNET_CHAIN_ID, input.vault),
    });
  if (input.registration) {
    const { registry7930, agentId } = input.registration;
    records.push({
      kind: "text",
      key: AGENT_REGISTRY_HINT_RECORD,
      value: formatRegistryHint(registry7930, agentId),
    });
    records.push({ kind: "text", key: agentRegistrationKey(registry7930, agentId), value: "1" });
  }
  records.push({
    kind: "data",
    key: accountsKey(HEDERA_TESTNET_CHAIN_ID),
    value: encodeAccounts([input.agentAddress]),
  });
  records.push({
    kind: "data",
    key: ACCOUNTS_CHAINS_RECORD,
    value: encodeAccountsChains([HEDERA_TESTNET_CHAIN_ID]),
  });
  if (input.consent) {
    records.push({
      kind: "data",
      key: accountProofKey(HEDERA_TESTNET_CHAIN_ID, input.agentAddress),
      value: encodeAccountProof(input.consent.expiresAt, input.consent.signature),
    });
  }
  records.push({
    kind: "data",
    key: PAYMENT_PREFERENCE_RECORD,
    value: encodePaymentPreference(input.payment),
  });
  records.push({
    kind: "data",
    key: PQ_KEY_RECORD(input.pqKey.alg),
    value: bytesToHexLower(input.pqKey.publicKey),
  });
  return records;
}

function bytesToHexLower(b: Uint8Array): Hex {
  let s = "0x";
  for (const x of b) s += x.toString(16).padStart(2, "0");
  return s as Hex;
}

/**
 * Group setter calls into multicall batches whose estimated gas stays under `maxGas`. `gasOf(i)` is a
 * per-call estimate. A single call over the limit gets its own batch (the caller decides whether to send).
 */
export function splitByGas(
  count: number,
  gasOf: (i: number) => bigint,
  maxGas: bigint,
): number[][] {
  const batches: number[][] = [];
  let cur: number[] = [];
  let sum = BigInt(0);
  for (let i = 0; i < count; i++) {
    const g = gasOf(i);
    if (cur.length > 0 && sum + g > maxGas) {
      batches.push(cur);
      cur = [];
      sum = BigInt(0);
    }
    cur.push(i);
    sum += g;
  }
  if (cur.length) batches.push(cur);
  return batches;
}
