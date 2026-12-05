/**
 * Step builders for every ENS write Lattice makes, plus the state reads the scripts use to stay
 * idempotent. Builders do no I/O; the end-to-end simulation (ens-simulate.ts) chains all of them.
 */
import {
  encodeFunctionData,
  keccak256,
  labelhash,
  stringToHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { normalize } from "viem/ens";
import {
  agentResolverVersion,
  ownedResolverSalt,
  predictProxyAddress,
  resolverInitData,
  setRecordCall,
  setterFor,
  userRegistryInitData,
  userRegistrySalt,
  type RecordSpec,
} from "../src/lib/ens/build";
import {
  ENS_SEPOLIA,
  REGISTRANT_ROLE_BITMAP,
  ethRegistrarAbi,
  ethRegistryAbi,
  mockUsdcAbi,
  permissionedResolverAbi,
  universalResolverAbi,
  userRegistryAbi,
  verifiableFactoryAbi,
} from "../src/lib/ens/contracts";
import { dnsEncodeName } from "../src/lib/ensip";
import type { Step } from "./ens-lib";

export const YEAR = 365 * 24 * 60 * 60;

// ---------------------------------------------------------------- factory

export async function proxyLogic(client: PublicClient): Promise<Address> {
  return client.readContract({
    address: ENS_SEPOLIA.verifiableFactory,
    abi: verifiableFactoryAbi,
    functionName: "proxyLogic",
  });
}

/** Predict on-chain and cross-check with the off-chain formula; they must agree. */
export async function predictProxy(
  client: PublicClient,
  deployer: Address,
  salt: bigint,
  logic: Address,
): Promise<Address> {
  const onchain = await client.readContract({
    address: ENS_SEPOLIA.verifiableFactory,
    abi: verifiableFactoryAbi,
    functionName: "predictProxyAddress",
    args: [deployer, salt],
  });
  const local = predictProxyAddress({
    factory: ENS_SEPOLIA.verifiableFactory,
    proxyLogic: logic,
    deployer,
    salt,
  });
  if (onchain.toLowerCase() !== local.toLowerCase())
    throw new Error(`proxy prediction mismatch: factory ${onchain}, local ${local}`);
  return onchain;
}

export function stepDeployResolver(
  owner: Address,
  salt: bigint,
  label: string,
  calls: readonly Hex[] = [],
): Step {
  return {
    label,
    from: owner,
    to: ENS_SEPOLIA.verifiableFactory,
    data: encodeFunctionData({
      abi: verifiableFactoryAbi,
      functionName: "deployProxy",
      args: [ENS_SEPOLIA.permissionedResolverImpl, salt, resolverInitData(owner, calls)],
    }),
  };
}

export function stepDeployUserRegistry(owner: Address, salt: bigint, label: string): Step {
  return {
    label,
    from: owner,
    to: ENS_SEPOLIA.verifiableFactory,
    data: encodeFunctionData({
      abi: verifiableFactoryAbi,
      functionName: "deployProxy",
      args: [ENS_SEPOLIA.userRegistryImpl, salt, userRegistryInitData(owner)],
    }),
  };
}

export const ownerResolverSalt = (owner: Address, version: number) =>
  ownedResolverSalt(owner, BigInt(version));
export const agentResolverSalt = (owner: Address, agentName: string) =>
  ownedResolverSalt(owner, agentResolverVersion(agentName));
export const parentRegistrySalt = (parentName: string, version: number) =>
  userRegistrySalt(parentName, BigInt(version));

// ---------------------------------------------------------------- registration (ETHRegistrar)

export function stepMintUsdc(owner: Address, amount: bigint): Step {
  return {
    label: `MockUSDC.mint(${amount} units)`,
    from: owner,
    to: ENS_SEPOLIA.mockUsdc,
    data: encodeFunctionData({ abi: mockUsdcAbi, functionName: "mint", args: [owner, amount] }),
  };
}

export function stepApproveUsdc(owner: Address, amount: bigint): Step {
  return {
    label: `MockUSDC.approve(ETHRegistrar, ${amount} units)`,
    from: owner,
    to: ENS_SEPOLIA.mockUsdc,
    data: encodeFunctionData({
      abi: mockUsdcAbi,
      functionName: "approve",
      args: [ENS_SEPOLIA.ethRegistrar, amount],
    }),
  };
}

export type RegisterParams = {
  label: string;
  owner: Address;
  secret: Hex;
  resolver: Address;
  duration: bigint;
};

export function stepCommit(owner: Address, commitment: Hex): Step {
  return {
    label: "ETHRegistrar.commit",
    from: owner,
    to: ENS_SEPOLIA.ethRegistrar,
    data: encodeFunctionData({ abi: ethRegistrarAbi, functionName: "commit", args: [commitment] }),
  };
}

export async function makeCommitment(client: PublicClient, p: RegisterParams): Promise<Hex> {
  return client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "makeCommitment",
    args: [p.label, p.owner, p.secret, zeroAddress, p.resolver, p.duration, zeroHash],
  });
}

export function stepRegister(p: RegisterParams, waitBefore: number): Step {
  return {
    label: `ETHRegistrar.register("${p.label}")`,
    from: p.owner,
    to: ENS_SEPOLIA.ethRegistrar,
    data: encodeFunctionData({
      abi: ethRegistrarAbi,
      functionName: "register",
      args: [
        p.label,
        p.owner,
        p.secret,
        zeroAddress,
        p.resolver,
        p.duration,
        ENS_SEPOLIA.mockUsdc,
        zeroHash,
      ],
    }),
    waitBefore,
  };
}

/**
 * Commit secret derived from an owner signature: reproducible across reruns (RFC 6979 signatures are
 * deterministic for a local key) without a state file, and unguessable by others. Never printed.
 */
export async function commitSecret(
  sign: (msg: string) => Promise<Hex>,
  label: string,
  owner: Address,
): Promise<Hex> {
  const sig = await sign(
    `Lattice ENS commit secret v1\nname: ${normalize(label)}.eth\nowner: ${owner.toLowerCase()}`,
  );
  return keccak256(stringToHex(sig));
}

// ---------------------------------------------------------------- fleet (UserRegistry)

export function stepSetSubregistry(owner: Address, anyId: bigint, registry: Address): Step {
  return {
    label: `ETHRegistry.setSubregistry(${registry})`,
    from: owner,
    to: ENS_SEPOLIA.ethRegistry,
    data: encodeFunctionData({
      abi: ethRegistryAbi,
      functionName: "setSubregistry",
      args: [anyId, registry],
    }),
  };
}

export function stepSetParent(owner: Address, registry: Address, parentLabel: string): Step {
  return {
    label: `UserRegistry.setParent(ETHRegistry, "${parentLabel}")`,
    from: owner,
    to: registry,
    data: encodeFunctionData({
      abi: userRegistryAbi,
      functionName: "setParent",
      args: [ENS_SEPOLIA.ethRegistry, parentLabel],
    }),
  };
}

export function stepRegisterSubname(
  owner: Address,
  registry: Address,
  sublabel: string,
  resolver: Address,
  expiry: bigint,
): Step {
  return {
    label: `UserRegistry.register("${sublabel}", resolver ${resolver})`,
    from: owner,
    to: registry,
    data: encodeFunctionData({
      abi: userRegistryAbi,
      functionName: "register",
      args: [sublabel, owner, zeroAddress, resolver, REGISTRANT_ROLE_BITMAP, expiry],
    }),
  };
}

export function stepSetSubnameResolver(
  owner: Address,
  registry: Address,
  anyId: bigint,
  resolver: Address,
): Step {
  return {
    label: `UserRegistry.setResolver(${resolver})`,
    from: owner,
    to: registry,
    data: encodeFunctionData({
      abi: userRegistryAbi,
      functionName: "setResolver",
      args: [anyId, resolver],
    }),
  };
}

export const labelId = (label: string) => BigInt(labelhash(normalize(label)));

// ---------------------------------------------------------------- records and roles (PermissionedResolver)

export function stepMulticall(
  from: Address,
  resolver: Address,
  name: string,
  records: readonly RecordSpec[],
  label: string,
): Step {
  return {
    label,
    from,
    to: resolver,
    data: encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "multicall",
      args: [records.map((r) => setRecordCall(name, r))],
    }),
  };
}

export function stepGrantTextSetter(
  owner: Address,
  resolver: Address,
  key: string,
  agent: Address,
): Step {
  return {
    label: `grantSetterRoles(setText "${key}") -> ${agent}`,
    from: owner,
    to: resolver,
    data: encodeFunctionData({
      abi: permissionedResolverAbi,
      functionName: "grantSetterRoles",
      args: [setterFor({ kind: "text", key }), agent],
    }),
  };
}

export function stepSetText(
  from: Address,
  resolver: Address,
  name: string,
  key: string,
  value: string,
): Step {
  return {
    label: `setText("${key}") from ${from}`,
    from,
    to: resolver,
    data: setRecordCall(name, { kind: "text", key, value }),
  };
}

export function stepSetData(
  from: Address,
  resolver: Address,
  name: string,
  key: string,
  value: Hex,
): Step {
  return {
    label: `setData("${key}") from ${from}`,
    from,
    to: resolver,
    data: setRecordCall(name, { kind: "data", key, value }),
  };
}

// ---------------------------------------------------------------- reads

/** Resolver set on the name's own registry entry (not inherited); via the Universal Resolver's findResolver. */
export async function exactResolver(client: PublicClient, name: string): Promise<Address | null> {
  const [resolver, , offset] = await client.readContract({
    address: ENS_SEPOLIA.universalResolver,
    abi: universalResolverAbi,
    functionName: "findResolver",
    args: [dnsEncodeName(name)],
  });
  if (resolver === zeroAddress || offset !== BigInt(0)) return null;
  return resolver;
}
