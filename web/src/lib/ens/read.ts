/**
 * Browser-safe ENS reads for Lattice agent names (viem public client only).
 *
 * - Text and address records: viem getEnsText / getEnsAddress (viem >= 2.35 resolves through the ENSv2
 *   Universal Resolver; checked against live Sepolia ENSv2 names with viem 2.58).
 * - Data records (ENSIP-24): the Permissioned Resolver has no `data()` getter; it is an extended
 *   resolver whose `resolve(name, data)` dispatches on `data(bytes32,string)`. We call the Universal
 *   Resolver's `resolve(dnsName, abi.encodeCall(data, (node, key)))` and decode the `bytes` result.
 */
import {
  ContractFunctionRevertedError,
  BaseError,
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  isAddress,
  namehash,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  AGENT_CONTEXT_RECORD,
  AGENT_LOG_RECORD,
  PAYMENT_PREFERENCE_RECORD,
  PQ_KEY_RECORD,
  accountProofKey,
  accountsKey,
  agentEndpointKey,
  agentRegistrationKey,
  decodePaymentPreference,
  dnsEncodeName,
  evmCoinType,
  type PaymentEntry,
} from "../ensip";
import { decodeEvm } from "../erc7930";
import {
  AGENT_REGISTRY_HINT_RECORD,
  AGENT_VAULT_RECORD,
  HEDERA_TESTNET_CHAIN_ID,
  parseCaip10,
  parseRegistryHint,
} from "./build";
import {
  DEFAULT_SEPOLIA_RPC,
  ENS_SEPOLIA,
  SEPOLIA_CHAIN_ID,
  permissionedResolverAbi,
  resolverProfileAbi,
  universalResolverAbi,
} from "./contracts";
import {
  decodeAccountProof,
  decodeAccounts,
  decodePqKey,
  verifyConsentProof,
  type AccountProof,
  type ConsentCheck,
} from "./decode";
import type { PqAlg } from "../pq";

export type ReadOptions = {
  client?: PublicClient;
  /**
   * Client for the account's own chain (Hedera testnet for chain 296). When given, an account with code
   * is reported as unverifiable here (ERC-1271 is not implemented); without it, the EOA path is assumed.
   */
  accountChainClient?: PublicClient;
  /** Unix seconds; defaults to the wall clock. */
  now?: bigint;
};

let defaultClient: PublicClient | undefined;

export function sepoliaClient(rpcUrl?: string): PublicClient {
  if (rpcUrl)
    return createPublicClient({ chain: sepolia, transport: http(rpcUrl) }) as PublicClient;
  defaultClient ??= createPublicClient({
    chain: sepolia,
    transport: http(DEFAULT_SEPOLIA_RPC),
  }) as PublicClient;
  return defaultClient;
}

const nowSec = () => BigInt(Math.floor(Date.now() / 1000));

function isRevert(e: unknown): boolean {
  return (
    e instanceof BaseError &&
    e.walk((x) => x instanceof ContractFunctionRevertedError) instanceof
      ContractFunctionRevertedError
  );
}

/** The resolver the Universal Resolver finds for `name` (zero address -> null). */
export async function findResolver(name: string, opts: ReadOptions = {}): Promise<Address | null> {
  const client = opts.client ?? sepoliaClient();
  const [resolver] = await client.readContract({
    address: ENS_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "findResolver",
    args: [dnsEncodeName(name)],
  });
  return resolver === zeroAddress ? null : resolver;
}

/** ENSIP-24 data record via the Universal Resolver. Missing name/resolver/record -> null. */
export async function getEnsData(
  name: string,
  key: string,
  opts: ReadOptions = {},
): Promise<Hex | null> {
  const client = opts.client ?? sepoliaClient();
  const norm = normalize(name);
  const call = encodeFunctionData({
    abi: resolverProfileAbi,
    functionName: "data",
    args: [namehash(norm), key],
  });
  try {
    const [result] = await client.readContract({
      address: ENS_SEPOLIA.universalResolver,
      abi: universalResolverAbi,
      functionName: "resolve",
      args: [dnsEncodeName(norm), call],
    });
    const value = decodeFunctionResult({
      abi: resolverProfileAbi,
      functionName: "data",
      data: result,
    });
    return value === "0x" ? null : value;
  } catch (e) {
    if (isRevert(e)) return null;
    throw e;
  }
}

/** ENSIP-5 text via viem (Universal Resolver). Empty -> null. */
export async function getText(
  name: string,
  key: string,
  opts: ReadOptions = {},
): Promise<string | null> {
  const client = opts.client ?? sepoliaClient();
  const v = await client.getEnsText({
    name: normalize(name),
    key,
    universalResolverAddress: ENS_SEPOLIA.universalResolver,
  });
  return v ? v : null;
}

/** ENSIP-9/11 address via viem (Universal Resolver). */
export async function getAddr(
  name: string,
  coinType: bigint | undefined,
  opts: ReadOptions = {},
): Promise<Address | null> {
  const client = opts.client ?? sepoliaClient();
  const v = await client.getEnsAddress({
    name: normalize(name),
    ...(coinType === undefined ? {} : { coinType }),
    universalResolverAddress: ENS_SEPOLIA.universalResolver,
  });
  // With a coinType, viem returns the raw record bytes (lowercase hex); checksum EVM addresses.
  return v && isAddress(v, { strict: false }) ? getAddress(v) : v;
}

/**
 * Read one record straight from a known resolver (no registry lookup). Used by the scripts before a
 * name is attached, and for idempotency checks.
 */
export async function readRecordDirect(
  client: PublicClient,
  resolver: Address,
  name: string,
  record: { kind: "text" | "data"; key: string } | { kind: "addr"; coinType: bigint },
): Promise<string | Hex> {
  const norm = normalize(name);
  const node = namehash(norm);
  const call =
    record.kind === "addr"
      ? encodeFunctionData({
          abi: resolverProfileAbi,
          functionName: "addr",
          args: [node, record.coinType],
        })
      : encodeFunctionData({
          abi: resolverProfileAbi,
          functionName: record.kind,
          args: [node, record.key],
        });
  const raw = await client.readContract({
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "resolve",
    args: [dnsEncodeName(norm), call],
  });
  if (record.kind === "text")
    return decodeFunctionResult({ abi: resolverProfileAbi, functionName: "text", data: raw });
  return decodeFunctionResult({
    abi: resolverProfileAbi,
    functionName: record.kind === "addr" ? "addr" : "data",
    data: raw,
  });
}

export type AccountConsentResult = ConsentCheck & {
  account: Address;
  listed: boolean;
  /** true when the account chain was checked for code (EOA confirmed). */
  codeChecked: boolean;
};

async function checkConsent(
  name: string,
  chainId: number,
  account: Address,
  listed: boolean,
  proof: AccountProof | null,
  opts: ReadOptions,
): Promise<AccountConsentResult> {
  let codeChecked = false;
  if (opts.accountChainClient) {
    const code = await opts.accountChainClient.getCode({ address: account });
    codeChecked = true;
    if (code && code !== "0x") {
      return {
        valid: false,
        reason: "account has code: ERC-1271 verification is not supported here",
        account,
        listed,
        codeChecked,
      };
    }
  }
  const check = await verifyConsentProof({
    node: namehash(normalize(name)),
    nameChainId: SEPOLIA_CHAIN_ID,
    accountChainId: chainId,
    account,
    proof,
    now: opts.now ?? nowSec(),
  });
  if (check.valid && !listed) {
    return {
      valid: false,
      reason: `account is not listed in ${accountsKey(chainId)}`,
      signer: check.signer,
      expiresAt: check.expiresAt,
      account,
      listed,
      codeChecked,
    };
  }
  return { ...check, account, listed, codeChecked };
}

/**
 * ENSIP-28 verification of one account (EOA path): the account must be listed in `accounts[<chainId>]`
 * and its proof record `accounts[<chainId>][<account>]` must recover to it via EIP-712 (domain chainId =
 * Sepolia, where the records live) and not be expired.
 */
export async function verifyAccountConsent(
  name: string,
  chainId: number,
  account: Address,
  opts: ReadOptions = {},
): Promise<AccountConsentResult> {
  const [list, proofHex] = await Promise.all([
    getEnsData(name, accountsKey(chainId), opts),
    getEnsData(name, accountProofKey(chainId, account), opts),
  ]);
  let listed = false;
  try {
    listed = decodeAccounts(list).some((a) => a.toLowerCase() === account.toLowerCase());
  } catch {
    listed = false;
  }
  let proof: AccountProof | null;
  try {
    proof = decodeAccountProof(proofHex);
  } catch {
    return {
      valid: false,
      reason: "proof record is not abi.encode(uint256, bytes)",
      account,
      listed,
      codeChecked: false,
    };
  }
  return checkConsent(name, chainId, account, listed, proof, opts);
}

export type AgentRegistration = {
  registry7930: Hex;
  chainId: bigint;
  registry: Address | undefined;
  agentId: string;
  key: string;
  value: string | null;
  /**
   * ENSIP-25 name side only: the record on the name is non-empty. This is NOT full verification;
   * call verifyRegistration() (./registration) for the registry side.
   */
  nameRecordSet: boolean;
  /** @deprecated Same value as `nameRecordSet`; kept until the UI switches. Not a full ENSIP-25 check. */
  verified: boolean;
  source: "hint" | "agent-registry";
};

export type AgentProfile = {
  name: string;
  resolver: Address | null;
  addr60: Address | null;
  addrHedera: Address | null;
  texts: {
    "agent-context": string | null;
    "agent-endpoint[web]": string | null;
    "agent-endpoint[mcp]": string | null;
    "agent-log": string | null;
    /** Project-defined: the vault as CAIP-10 `eip155:296:<address>`. Always set by resolveAgent. */
    "agent-vault"?: string | null;
  };
  /** Parsed `agent-vault`; null when absent or malformed. Always set by resolveAgent. */
  vault?: { chainId: number; address: Address } | null;
  /** Set when `agent-vault` exists but is not a strict CAIP-10 EVM account id. */
  vaultError?: string;
  registrations: AgentRegistration[];
  accounts296: Address[];
  accountProofs: AccountConsentResult[];
  paymentPreference: PaymentEntry[] | null;
  /** Set when a record exists but does not decode (the record is then treated as absent). */
  errors: string[];
  pqKey: { alg: PqAlg; publicKey: Uint8Array } | null;
};

/**
 * Resolve everything Lattice publishes on an agent name. ENSIP-25 keys cannot be enumerated, so pass
 * `{ registry7930, agentId }`, or the name's `agent-registry` text (`<registry7930>:<agentId>`) is used.
 */
export async function resolveAgent(
  name: string,
  opts: ReadOptions & { registry7930?: Hex; agentId?: string | bigint } = {},
): Promise<AgentProfile> {
  const norm = normalize(name);
  const errors: string[] = [];
  const [
    resolver,
    addr60,
    addrHedera,
    context,
    web,
    mcp,
    log,
    vaultText,
    hint,
    accountsHex,
    payHex,
    pq65,
    pq44,
  ] = await Promise.all([
    findResolver(norm, opts),
    getAddr(norm, undefined, opts),
    getAddr(norm, evmCoinType(HEDERA_TESTNET_CHAIN_ID), opts),
    getText(norm, AGENT_CONTEXT_RECORD, opts),
    getText(norm, agentEndpointKey("web"), opts),
    getText(norm, agentEndpointKey("mcp"), opts),
    getText(norm, AGENT_LOG_RECORD, opts),
    getText(norm, AGENT_VAULT_RECORD, opts),
    getText(norm, AGENT_REGISTRY_HINT_RECORD, opts),
    getEnsData(norm, accountsKey(HEDERA_TESTNET_CHAIN_ID), opts),
    getEnsData(norm, PAYMENT_PREFERENCE_RECORD, opts),
    getEnsData(norm, PQ_KEY_RECORD("ML-DSA-65"), opts),
    getEnsData(norm, PQ_KEY_RECORD("ML-DSA-44"), opts),
  ]);

  // ENSIP-25
  const wanted: { registry7930: Hex; agentId: string; source: AgentRegistration["source"] }[] = [];
  if (opts.registry7930 !== undefined && opts.agentId !== undefined) {
    wanted.push({
      registry7930: opts.registry7930.toLowerCase() as Hex,
      agentId: String(opts.agentId),
      source: "hint",
    });
  } else if (hint) {
    const parsed = parseRegistryHint(hint);
    if (parsed) wanted.push({ ...parsed, source: "agent-registry" });
    else errors.push(`${AGENT_REGISTRY_HINT_RECORD}: not <erc7930 hex>:<agentId>`);
  }
  const registrations = await Promise.all(
    wanted.map(async (w): Promise<AgentRegistration> => {
      const key = agentRegistrationKey(w.registry7930, w.agentId);
      const value = await getText(norm, key, opts);
      const { chainId, address } = decodeEvm(w.registry7930);
      return {
        registry7930: w.registry7930,
        chainId,
        registry: address,
        agentId: w.agentId,
        key,
        value,
        nameRecordSet: !!value,
        verified: !!value,
        source: w.source,
      };
    }),
  );

  // Project-defined agent-vault (CAIP-10)
  const vault = vaultText ? parseCaip10(vaultText) : null;
  const vaultError =
    vaultText && !vault ? `${AGENT_VAULT_RECORD}: not a CAIP-10 eip155 account id` : undefined;
  if (vaultError) errors.push(vaultError);

  // ENSIP-28
  let accounts296: Address[] = [];
  try {
    accounts296 = decodeAccounts(accountsHex);
  } catch (e) {
    errors.push(`${accountsKey(HEDERA_TESTNET_CHAIN_ID)}: ${(e as Error).message}`);
  }
  const accountProofs = await Promise.all(
    accounts296.map(async (account) => {
      const proofHex = await getEnsData(
        norm,
        accountProofKey(HEDERA_TESTNET_CHAIN_ID, account),
        opts,
      );
      let proof: AccountProof | null = null;
      try {
        proof = decodeAccountProof(proofHex);
      } catch {
        return {
          valid: false as const,
          reason: "proof record is not abi.encode(uint256, bytes)",
          account,
          listed: true,
          codeChecked: false,
        };
      }
      return checkConsent(norm, HEDERA_TESTNET_CHAIN_ID, account, true, proof, opts);
    }),
  );

  // ENSIP-31: a malformed record is ignored as a whole.
  let paymentPreference: PaymentEntry[] | null = null;
  if (payHex) {
    try {
      paymentPreference = decodePaymentPreference(payHex);
    } catch (e) {
      errors.push(`${PAYMENT_PREFERENCE_RECORD}: ${(e as Error).message}`);
    }
  }

  // Project-defined pq-key
  let pqKey: AgentProfile["pqKey"] = null;
  for (const [alg, value] of [
    ["ML-DSA-65", pq65],
    ["ML-DSA-44", pq44],
  ] as const) {
    if (pqKey || !value) continue;
    try {
      pqKey = decodePqKey(alg, value);
    } catch (e) {
      errors.push(`${PQ_KEY_RECORD(alg)}: ${(e as Error).message}`);
    }
  }

  return {
    name: norm,
    resolver,
    addr60,
    addrHedera,
    texts: {
      "agent-context": context,
      "agent-endpoint[web]": web,
      "agent-endpoint[mcp]": mcp,
      "agent-log": log,
      "agent-vault": vaultText,
    },
    vault,
    ...(vaultError ? { vaultError } : {}),
    registrations,
    accounts296,
    accountProofs,
    paymentPreference,
    errors,
    pqKey,
  };
}
