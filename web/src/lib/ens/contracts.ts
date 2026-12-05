/**
 * ENSv2 on Sepolia: addresses, role bits and the minimal ABIs Lattice uses.
 *
 * Address source (all re-checked on-chain with eth_getCode / eth_call on 2026-12-05):
 *   ENS docs Deployments page (https://docs.ens.domains/learn/deployments), which is generated from
 *   contracts-v2 at commit 5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb:
 *   https://github.com/ensdomains/contracts-v2/blob/5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb/contracts/docs/addresses/sepolia.md
 * ABI source: the deployment artifacts at the same commit, `contracts/deployments/sepolia/<Name>.json`
 * (UserRegistryImpl from `contracts/deployments/sepolia-adhoc/`). The ABI arrays below were extracted
 * mechanically from those files (selected functions/events, all custom errors), not typed by hand.
 *
 * The docs ask clients not to hard-code resolver addresses or cache token ids; this file only pins
 * protocol contracts. Token ids and resolvers are always read at transaction time.
 */
import type { Address } from "viem";

export const SEPOLIA_CHAIN_ID = 11155111;
export const DEFAULT_SEPOLIA_RPC = "https://ethereum-sepolia-rpc.publicnode.com";
export const SEPOLIA_EXPLORER = "https://sepolia.etherscan.io";

export const ENS_SEPOLIA = {
  /** RootRegistry (addresses.md). `getSubregistry("eth")` returns ETHRegistry (checked on-chain). */
  rootRegistry: "0xb458d6a3a77919449d03e7a6903c26827c1ec43f",
  /** ETHRegistry, the PermissionedRegistry for `.eth` 2LDs (addresses.md; ETHRegistrar.ETH_REGISTRY() matches). */
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  /** ETHRegistrar (addresses.md). MIN_COMMITMENT_AGE 60 s, MAX 86400 s, MIN_REGISTER_DURATION 28 days (on-chain). */
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  /** StandardRentPriceOracle (addresses.md; ETHRegistrar.rentPriceOracle() matches). */
  rentPriceOracle: "0x8196665d4ca7488b6474a9ec8e7d2719fb42263a",
  /** VerifiableFactory (addresses.md). Sepolia has one factory for resolvers and user registries. */
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  /** PermissionedResolverImpl (addresses.md). */
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  /**
   * UserRegistryImpl, ad hoc deployment of 2026-11-11 (addresses.md changelog, `sepolia-adhoc`).
   * The 2026-10-01 impl 0x9bd8a88719068d09ecee662f36c0e3856708366a still works on chain but the
   * ENS Explorer refuses to attach registries deployed from it (docs, Verifiable Factory page).
   */
  userRegistryImpl: "0x0822d199699f0a9d378617817a1439663234a126",
  /**
   * Universal Resolver entry point (UpgradableUniversalResolverProxy, addresses.md). On-chain it
   * delegates to ManagedUniversalResolverProxy 0x6d80F2172CFdEc5730fE683860C33d26fC42e6F1, whose
   * implementation is UniversalResolverV2 0x24e1d8e068620b647ca097f961a61055f4f42d72; isENSv2() = true.
   */
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  /** MockUSDC, 6 decimals, open `mint(address,uint256)` (addresses.md; isPaymentToken = true on the oracle). */
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
} as const satisfies Record<string, Address>;

/**
 * ERC-8004 IdentityRegistry on Hedera testnet (chain 296). Source:
 * https://github.com/erc-8004/erc-8004-contracts README "Hedera Testnet"; ABI from `abis/IdentityRegistry.json`
 * in that repo. On-chain: name() = "AgentIdentity", getVersion() = "2.0.0".
 */
export const ERC8004_HEDERA_TESTNET = {
  chainId: 296,
  rpc: "https://testnet.hashio.io/api",
  explorer: "https://hashscan.io/testnet",
  identityRegistry: "0x8004A818BFB912233c491871b3d84c89A494BD9e",
} as const;

/** `0x1111…1111`: every role and every admin role (EACBaseRolesLib.ALL_ROLES; docs Verifiable Factory examples). */
export const ALL_ROLES = BigInt(`0x${"1".repeat(64)}`);

/** contracts/src/resolver/libraries/PermissionedResolverLib.sol */
export const RESOLVER_ROLES = {
  SET_ADDRESS: BigInt(1) << BigInt(0),
  SET_TEXT: BigInt(1) << BigInt(4),
  SET_CONTENTHASH: BigInt(1) << BigInt(8),
  SET_ABI: BigInt(1) << BigInt(12),
  SET_INTERFACE: BigInt(1) << BigInt(16),
  SET_NAME: BigInt(1) << BigInt(20),
  SET_DATA: BigInt(1) << BigInt(24),
  LINK: BigInt(1) << BigInt(28),
} as const;

/** contracts/src/registry/libraries/RegistryRolesLib.sol */
const ADMIN = BigInt(128);
export const REGISTRY_ROLES = {
  REGISTRAR: BigInt(1) << BigInt(0),
  SET_PARENT: BigInt(1) << BigInt(8),
  UNREGISTER: BigInt(1) << BigInt(12),
  RENEW: BigInt(1) << BigInt(16),
  SET_SUBREGISTRY: BigInt(1) << BigInt(20),
  SET_RESOLVER: BigInt(1) << BigInt(24),
  CAN_TRANSFER_ADMIN: (BigInt(1) << BigInt(28)) << ADMIN,
} as const;

/**
 * Roles the ETHRegistrar gives a registrant (ETHRegistrar.sol REGISTRATION_ROLE_BITMAP). Lattice uses the
 * same set for agent subnames minted on its UserRegistry; admin roles on a name can only be set at mint.
 */
export const REGISTRANT_ROLE_BITMAP =
  REGISTRY_ROLES.SET_SUBREGISTRY |
  (REGISTRY_ROLES.SET_SUBREGISTRY << ADMIN) |
  REGISTRY_ROLES.SET_RESOLVER |
  (REGISTRY_ROLES.SET_RESOLVER << ADMIN) |
  REGISTRY_ROLES.CAN_TRANSFER_ADMIN;

/**
 * Resolver profile getters, used as the `data` argument of `resolve(bytes name, bytes data)` on the
 * Universal Resolver. The Permissioned Resolver has no direct getters; it is an extended resolver
 * (AbstractRecordResolver.resolve) that dispatches on these selectors. ENSIP-5 text, ENSIP-9 addr,
 * ENSIP-24 data (interface id 0xecbfada3), and the resolver-side multicall.
 */
export const resolverProfileAbi = [
  {
    type: "function",
    name: "text",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "key", type: "string" },
    ],
    outputs: [{ name: "", type: "string" }],
  },
  {
    type: "function",
    name: "addr",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "coinType", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
  {
    type: "function",
    name: "data",
    stateMutability: "view",
    inputs: [
      { name: "node", type: "bytes32" },
      { name: "key", type: "string" },
    ],
    outputs: [{ name: "", type: "bytes" }],
  },
] as const;

// ---------------------------------------------------------------- generated ABIs

export const ethRegistrarAbi = [
  {
    inputs: [
      { name: "commitment", type: "bytes32" },
      { name: "validFrom", type: "uint64" },
      { name: "blockTimestamp", type: "uint64" },
    ],
    name: "CommitmentTooNew",
    type: "error",
  },
  {
    inputs: [
      { name: "commitment", type: "bytes32" },
      { name: "validTo", type: "uint64" },
      { name: "blockTimestamp", type: "uint64" },
    ],
    name: "CommitmentTooOld",
    type: "error",
  },
  {
    inputs: [
      { name: "duration", type: "uint64" },
      { name: "minDuration", type: "uint64" },
    ],
    name: "DurationTooShort",
    type: "error",
  },
  { inputs: [], name: "InvalidOwner", type: "error" },
  { inputs: [], name: "MaxCommitmentAgeTooLow", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "NameNotAvailable", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "NameNotRenewable", type: "error" },
  { inputs: [{ name: "owner", type: "address" }], name: "OwnableInvalidOwner", type: "error" },
  {
    inputs: [{ name: "account", type: "address" }],
    name: "OwnableUnauthorizedAccount",
    type: "error",
  },
  { inputs: [{ name: "token", type: "address" }], name: "SafeERC20FailedOperation", type: "error" },
  {
    inputs: [{ name: "commitment", type: "bytes32" }],
    name: "UnexpiredCommitmentExists",
    type: "error",
  },
  {
    anonymous: false,
    inputs: [{ indexed: false, name: "commitment", type: "bytes32" }],
    name: "CommitmentMade",
    type: "event",
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, name: "tokenId", type: "uint256" },
      { indexed: false, name: "label", type: "string" },
      { indexed: false, name: "owner", type: "address" },
      { indexed: false, name: "subregistry", type: "address" },
      { indexed: false, name: "resolver", type: "address" },
      { indexed: false, name: "duration", type: "uint64" },
      { indexed: false, name: "paymentToken", type: "address" },
      { indexed: true, name: "referrer", type: "bytes32" },
      { indexed: false, name: "base", type: "uint256" },
      { indexed: false, name: "premium", type: "uint256" },
    ],
    name: "NameRegistered",
    type: "event",
  },
  {
    inputs: [],
    name: "MAX_COMMITMENT_AGE",
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "MIN_COMMITMENT_AGE",
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "MIN_REGISTER_DURATION",
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "commitment", type: "bytes32" }],
    name: "commit",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ name: "commitment", type: "bytes32" }],
    name: "commitmentAt",
    outputs: [{ name: "commitTime", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "label", type: "string" },
      { name: "duration", type: "uint64" },
      { name: "paymentToken", type: "address" },
    ],
    name: "getRegisterPrice",
    outputs: [
      { name: "base", type: "uint256" },
      { name: "premium", type: "uint256" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "isAvailable",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "secret", type: "bytes32" },
      { name: "subregistry", type: "address" },
      { name: "resolver", type: "address" },
      { name: "duration", type: "uint64" },
      { name: "referrer", type: "bytes32" },
    ],
    name: "makeCommitment",
    outputs: [{ name: "", type: "bytes32" }],
    stateMutability: "pure",
    type: "function",
  },
  {
    inputs: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "secret", type: "bytes32" },
      { name: "subregistry", type: "address" },
      { name: "resolver", type: "address" },
      { name: "duration", type: "uint64" },
      { name: "paymentToken", type: "address" },
      { name: "referrer", type: "bytes32" },
    ],
    name: "register",
    outputs: [{ name: "tokenId", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [],
    name: "rentPriceOracle",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const ethRegistryAbi = [
  {
    inputs: [
      { name: "oldExpiry", type: "uint64" },
      { name: "newExpiry", type: "uint64" },
    ],
    name: "CannotReduceExpiry",
    type: "error",
  },
  { inputs: [{ name: "expiry", type: "uint64" }], name: "CannotSetPastExpiry", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotGrantRoles",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotRevokeRoles",
    type: "error",
  },
  { inputs: [], name: "EACInvalidAccount", type: "error" },
  {
    inputs: [{ name: "roleBitmap", type: "uint256" }],
    name: "EACInvalidRoleBitmap",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMaxAssignees",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMinAssignees",
    type: "error",
  },
  { inputs: [], name: "EACRootResourceNotAllowed", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACUnauthorizedAccountRoles",
    type: "error",
  },
  {
    inputs: [
      { name: "sender", type: "address" },
      { name: "balance", type: "uint256" },
      { name: "needed", type: "uint256" },
      { name: "tokenId", type: "uint256" },
    ],
    name: "ERC1155InsufficientBalance",
    type: "error",
  },
  {
    inputs: [{ name: "approver", type: "address" }],
    name: "ERC1155InvalidApprover",
    type: "error",
  },
  {
    inputs: [
      { name: "idsLength", type: "uint256" },
      { name: "valuesLength", type: "uint256" },
    ],
    name: "ERC1155InvalidArrayLength",
    type: "error",
  },
  {
    inputs: [{ name: "operator", type: "address" }],
    name: "ERC1155InvalidOperator",
    type: "error",
  },
  {
    inputs: [{ name: "receiver", type: "address" }],
    name: "ERC1155InvalidReceiver",
    type: "error",
  },
  { inputs: [{ name: "sender", type: "address" }], name: "ERC1155InvalidSender", type: "error" },
  {
    inputs: [
      { name: "operator", type: "address" },
      { name: "owner", type: "address" },
    ],
    name: "ERC1155MissingApprovalForAll",
    type: "error",
  },
  { inputs: [{ name: "label", type: "string" }], name: "LabelAlreadyRegistered", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "LabelAlreadyReserved", type: "error" },
  { inputs: [{ name: "tokenId", type: "uint256" }], name: "LabelExpired", type: "error" },
  {
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "from", type: "address" },
    ],
    name: "TransferDisallowed",
    type: "error",
  },
  { inputs: [], name: "TransferUnsafeUntilRegistryIsEmancipated", type: "error" },
  {
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "from", type: "address" },
    ],
    name: "TransferUnsafeWithMultipleAssignees",
    type: "error",
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, name: "tokenId", type: "uint256" },
      { indexed: true, name: "subregistry", type: "address" },
      { indexed: true, name: "sender", type: "address" },
    ],
    name: "SubregistryUpdated",
    type: "event",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "findTokenId",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "anyId", type: "uint256" }],
    name: "getExpiry",
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "getResolver",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "anyId", type: "uint256" }],
    name: "getState",
    outputs: [
      {
        components: [
          { name: "status", type: "uint8" },
          { name: "expiry", type: "uint64" },
          { name: "latestOwner", type: "address" },
          { name: "tokenId", type: "uint256" },
          { name: "resource", type: "uint256" },
        ],
        name: "state",
        type: "tuple",
      },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "getSubregistry",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "hasRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "tokenId", type: "uint256" }],
    name: "latestOwnerOf",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "roles",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "resolver", type: "address" },
    ],
    name: "setResolver",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "registry", type: "address" },
    ],
    name: "setSubregistry",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const userRegistryAbi = [
  { inputs: [{ name: "target", type: "address" }], name: "AddressEmptyCode", type: "error" },
  {
    inputs: [
      { name: "oldExpiry", type: "uint64" },
      { name: "newExpiry", type: "uint64" },
    ],
    name: "CannotReduceExpiry",
    type: "error",
  },
  { inputs: [{ name: "expiry", type: "uint64" }], name: "CannotSetPastExpiry", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotGrantRoles",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotRevokeRoles",
    type: "error",
  },
  { inputs: [], name: "EACInvalidAccount", type: "error" },
  {
    inputs: [{ name: "roleBitmap", type: "uint256" }],
    name: "EACInvalidRoleBitmap",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMaxAssignees",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMinAssignees",
    type: "error",
  },
  { inputs: [], name: "EACRootResourceNotAllowed", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACUnauthorizedAccountRoles",
    type: "error",
  },
  {
    inputs: [
      { name: "sender", type: "address" },
      { name: "balance", type: "uint256" },
      { name: "needed", type: "uint256" },
      { name: "tokenId", type: "uint256" },
    ],
    name: "ERC1155InsufficientBalance",
    type: "error",
  },
  {
    inputs: [{ name: "approver", type: "address" }],
    name: "ERC1155InvalidApprover",
    type: "error",
  },
  {
    inputs: [
      { name: "idsLength", type: "uint256" },
      { name: "valuesLength", type: "uint256" },
    ],
    name: "ERC1155InvalidArrayLength",
    type: "error",
  },
  {
    inputs: [{ name: "operator", type: "address" }],
    name: "ERC1155InvalidOperator",
    type: "error",
  },
  {
    inputs: [{ name: "receiver", type: "address" }],
    name: "ERC1155InvalidReceiver",
    type: "error",
  },
  { inputs: [{ name: "sender", type: "address" }], name: "ERC1155InvalidSender", type: "error" },
  {
    inputs: [
      { name: "operator", type: "address" },
      { name: "owner", type: "address" },
    ],
    name: "ERC1155MissingApprovalForAll",
    type: "error",
  },
  {
    inputs: [{ name: "implementation", type: "address" }],
    name: "ERC1967InvalidImplementation",
    type: "error",
  },
  { inputs: [], name: "ERC1967NonPayable", type: "error" },
  { inputs: [], name: "FailedCall", type: "error" },
  { inputs: [], name: "InvalidInitialization", type: "error" },
  { inputs: [], name: "InvalidOwner", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "LabelAlreadyRegistered", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "LabelAlreadyReserved", type: "error" },
  { inputs: [{ name: "tokenId", type: "uint256" }], name: "LabelExpired", type: "error" },
  { inputs: [], name: "NotInitializing", type: "error" },
  {
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "from", type: "address" },
    ],
    name: "TransferDisallowed",
    type: "error",
  },
  { inputs: [], name: "TransferUnsafeUntilRegistryIsEmancipated", type: "error" },
  {
    inputs: [
      { name: "tokenId", type: "uint256" },
      { name: "from", type: "address" },
    ],
    name: "TransferUnsafeWithMultipleAssignees",
    type: "error",
  },
  { inputs: [], name: "UUPSUnauthorizedCallContext", type: "error" },
  {
    inputs: [{ name: "slot", type: "bytes32" }],
    name: "UUPSUnsupportedProxiableUUID",
    type: "error",
  },
  {
    inputs: [{ name: "implementation", type: "address" }],
    name: "UpgradeTargetNotApproved",
    type: "error",
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, name: "tokenId", type: "uint256" },
      { indexed: true, name: "labelHash", type: "bytes32" },
      { indexed: false, name: "label", type: "string" },
      { indexed: false, name: "owner", type: "address" },
      { indexed: false, name: "expiry", type: "uint64" },
      { indexed: true, name: "sender", type: "address" },
    ],
    name: "LabelRegistered",
    type: "event",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "findOwner",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "findTokenId",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "anyId", type: "uint256" }],
    name: "getExpiry",
    outputs: [{ name: "", type: "uint64" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "getParent",
    outputs: [
      { name: "parent", type: "address" },
      { name: "label", type: "string" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "getResolver",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "label", type: "string" }],
    name: "getSubregistry",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "hasRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "hasRootRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          { name: "account", type: "address" },
          { name: "roleBitmap", type: "uint256" },
        ],
        name: "grants",
        type: "tuple[]",
      },
    ],
    name: "initialize",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "label", type: "string" },
      { name: "owner", type: "address" },
      { name: "registry", type: "address" },
      { name: "resolver", type: "address" },
      { name: "roleBitmap", type: "uint256" },
      { name: "expiry", type: "uint64" },
    ],
    name: "register",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "parent", type: "address" },
      { name: "label", type: "string" },
    ],
    name: "setParent",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "anyId", type: "uint256" },
      { name: "resolver", type: "address" },
    ],
    name: "setResolver",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const verifiableFactoryAbi = [
  { inputs: [{ name: "proxy", type: "address" }], name: "VerificationFailed", type: "error" },
  {
    anonymous: false,
    inputs: [
      { indexed: true, name: "sender", type: "address" },
      { indexed: true, name: "proxyAddress", type: "address" },
      { indexed: false, name: "salt", type: "uint256" },
      { indexed: false, name: "implementation", type: "address" },
    ],
    name: "ProxyDeployed",
    type: "event",
  },
  {
    inputs: [
      { name: "implementation", type: "address" },
      { name: "salt", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
    name: "deployProxy",
    outputs: [{ name: "proxy", type: "address" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "deployer", type: "address" },
      { name: "salt", type: "uint256" },
    ],
    name: "predictProxyAddress",
    outputs: [{ name: "proxy", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "proxyLogic",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "proxy", type: "address" }],
    name: "verifyContract",
    outputs: [{ name: "implementation", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const permissionedResolverAbi = [
  { inputs: [{ name: "target", type: "address" }], name: "AddressEmptyCode", type: "error" },
  { inputs: [{ name: "dns", type: "bytes" }], name: "DNSDecodingFailed", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotGrantRoles",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACCannotRevokeRoles",
    type: "error",
  },
  { inputs: [], name: "EACInvalidAccount", type: "error" },
  {
    inputs: [{ name: "roleBitmap", type: "uint256" }],
    name: "EACInvalidRoleBitmap",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMaxAssignees",
    type: "error",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "role", type: "uint256" },
    ],
    name: "EACMinAssignees",
    type: "error",
  },
  { inputs: [], name: "EACRootResourceNotAllowed", type: "error" },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "EACUnauthorizedAccountRoles",
    type: "error",
  },
  {
    inputs: [{ name: "implementation", type: "address" }],
    name: "ERC1967InvalidImplementation",
    type: "error",
  },
  { inputs: [], name: "ERC1967NonPayable", type: "error" },
  { inputs: [], name: "FailedCall", type: "error" },
  { inputs: [{ name: "contentType", type: "uint256" }], name: "InvalidContentType", type: "error" },
  { inputs: [{ name: "addressBytes", type: "bytes" }], name: "InvalidEVMAddress", type: "error" },
  { inputs: [], name: "InvalidInitialization", type: "error" },
  { inputs: [], name: "InvalidRecord", type: "error" },
  { inputs: [], name: "NotInitializing", type: "error" },
  { inputs: [], name: "UUPSUnauthorizedCallContext", type: "error" },
  {
    inputs: [{ name: "slot", type: "bytes32" }],
    name: "UUPSUnsupportedProxiableUUID",
    type: "error",
  },
  {
    inputs: [{ name: "selector", type: "bytes4" }],
    name: "UnsupportedResolverProfile",
    type: "error",
  },
  {
    inputs: [{ name: "setter", type: "bytes" }],
    name: "decodeSetter",
    outputs: [
      { name: "arg", type: "bytes" },
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
    ],
    stateMutability: "pure",
    type: "function",
  },
  {
    inputs: [{ name: "node", type: "bytes32" }],
    name: "getRecordId",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "setter", type: "bytes" },
      { name: "account", type: "address" },
    ],
    name: "grantSetterRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "hasRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "roleBitmap", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "hasRootRoles",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      {
        components: [
          { name: "account", type: "address" },
          { name: "roleBitmap", type: "uint256" },
        ],
        name: "grants",
        type: "tuple[]",
      },
      { name: "calls", type: "bytes[]" },
    ],
    name: "initialize",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ name: "calls", type: "bytes[]" }],
    name: "multicall",
    outputs: [{ name: "results", type: "bytes[]" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    name: "resolve",
    outputs: [{ name: "", type: "bytes" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "resource", type: "uint256" },
      { name: "account", type: "address" },
    ],
    name: "roles",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "coinType", type: "uint256" },
      { name: "addressBytes", type: "bytes" },
    ],
    name: "setAddress",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "key", type: "string" },
      { name: "value", type: "bytes" },
    ],
    name: "setData",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "key", type: "string" },
      { name: "value", type: "string" },
    ],
    name: "setText",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

export const universalResolverAbi = [
  { inputs: [{ name: "dns", type: "bytes" }], name: "DNSDecodingFailed", type: "error" },
  { inputs: [{ name: "ens", type: "string" }], name: "DNSEncodingFailed", type: "error" },
  { inputs: [], name: "EmptyAddress", type: "error" },
  {
    inputs: [
      { name: "status", type: "uint16" },
      { name: "message", type: "string" },
    ],
    name: "HttpError",
    type: "error",
  },
  { inputs: [], name: "InvalidBatchGatewayResponse", type: "error" },
  { inputs: [], name: "LabelIsEmpty", type: "error" },
  { inputs: [{ name: "label", type: "string" }], name: "LabelIsTooLong", type: "error" },
  {
    inputs: [
      { name: "normalizedName", type: "bytes" },
      { name: "result", type: "bytes" },
      { name: "resolver", type: "address" },
    ],
    name: "NormalizationChangedName",
    type: "error",
  },
  {
    inputs: [
      { name: "sender", type: "address" },
      { name: "urls", type: "string[]" },
      { name: "callData", type: "bytes" },
      { name: "callbackFunction", type: "bytes4" },
      { name: "extraData", type: "bytes" },
    ],
    name: "OffchainLookup",
    type: "error",
  },
  {
    inputs: [
      { name: "offset", type: "uint256" },
      { name: "length", type: "uint256" },
    ],
    name: "OffsetOutOfBoundsError",
    type: "error",
  },
  {
    inputs: [{ name: "primary", type: "string" }],
    name: "PrimaryNameNotNormalized",
    type: "error",
  },
  { inputs: [{ name: "errorData", type: "bytes" }], name: "ResolverError", type: "error" },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "resolver", type: "address" },
    ],
    name: "ResolverNotContract",
    type: "error",
  },
  { inputs: [{ name: "name", type: "bytes" }], name: "ResolverNotFound", type: "error" },
  {
    inputs: [
      { name: "primary", type: "string" },
      { name: "primaryAddress", type: "bytes" },
    ],
    name: "ReverseAddressMismatch",
    type: "error",
  },
  { inputs: [{ name: "", type: "bytes" }], name: "UnsafeBatchGatewayResponse", type: "error" },
  {
    inputs: [{ name: "selector", type: "bytes4" }],
    name: "UnsupportedResolverProfile",
    type: "error",
  },
  {
    inputs: [{ name: "name", type: "bytes" }],
    name: "findResolver",
    outputs: [
      { name: "resolver", type: "address" },
      { name: "node", type: "bytes32" },
      { name: "offset", type: "uint256" },
    ],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "name", type: "bytes" },
      { name: "data", type: "bytes" },
    ],
    name: "resolve",
    outputs: [
      { name: "", type: "bytes" },
      { name: "", type: "address" },
    ],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const mockUsdcAbi = [
  { inputs: [], name: "ECDSAInvalidSignature", type: "error" },
  {
    inputs: [{ name: "length", type: "uint256" }],
    name: "ECDSAInvalidSignatureLength",
    type: "error",
  },
  { inputs: [{ name: "s", type: "bytes32" }], name: "ECDSAInvalidSignatureS", type: "error" },
  {
    inputs: [
      { name: "spender", type: "address" },
      { name: "allowance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
    name: "ERC20InsufficientAllowance",
    type: "error",
  },
  {
    inputs: [
      { name: "sender", type: "address" },
      { name: "balance", type: "uint256" },
      { name: "needed", type: "uint256" },
    ],
    name: "ERC20InsufficientBalance",
    type: "error",
  },
  { inputs: [{ name: "approver", type: "address" }], name: "ERC20InvalidApprover", type: "error" },
  { inputs: [{ name: "receiver", type: "address" }], name: "ERC20InvalidReceiver", type: "error" },
  { inputs: [{ name: "sender", type: "address" }], name: "ERC20InvalidSender", type: "error" },
  { inputs: [{ name: "spender", type: "address" }], name: "ERC20InvalidSpender", type: "error" },
  {
    inputs: [{ name: "deadline", type: "uint256" }],
    name: "ERC2612ExpiredSignature",
    type: "error",
  },
  {
    inputs: [
      { name: "signer", type: "address" },
      { name: "owner", type: "address" },
    ],
    name: "ERC2612InvalidSigner",
    type: "error",
  },
  {
    inputs: [
      { name: "account", type: "address" },
      { name: "currentNonce", type: "uint256" },
    ],
    name: "InvalidAccountNonce",
    type: "error",
  },
  { inputs: [], name: "InvalidShortString", type: "error" },
  { inputs: [{ name: "str", type: "string" }], name: "StringTooLong", type: "error" },
  {
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    name: "allowance",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "spender", type: "address" },
      { name: "value", type: "uint256" },
    ],
    name: "approve",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ name: "account", type: "address" }],
    name: "balanceOf",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "decimals",
    outputs: [{ name: "", type: "uint8" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    name: "mint",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [],
    name: "symbol",
    outputs: [{ name: "", type: "string" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const rentPriceOracleAbi = [
  {
    inputs: [{ name: "paymentToken", type: "address" }],
    name: "isPaymentToken",
    outputs: [{ name: "", type: "bool" }],
    stateMutability: "view",
    type: "function",
  },
] as const;

export const erc8004IdentityRegistryAbi = [
  { inputs: [{ name: "target", type: "address" }], name: "AddressEmptyCode", type: "error" },
  { inputs: [], name: "ECDSAInvalidSignature", type: "error" },
  {
    inputs: [{ name: "length", type: "uint256" }],
    name: "ECDSAInvalidSignatureLength",
    type: "error",
  },
  { inputs: [{ name: "s", type: "bytes32" }], name: "ECDSAInvalidSignatureS", type: "error" },
  {
    inputs: [{ name: "implementation", type: "address" }],
    name: "ERC1967InvalidImplementation",
    type: "error",
  },
  { inputs: [], name: "ERC1967NonPayable", type: "error" },
  {
    inputs: [
      { name: "sender", type: "address" },
      { name: "tokenId", type: "uint256" },
      { name: "owner", type: "address" },
    ],
    name: "ERC721IncorrectOwner",
    type: "error",
  },
  {
    inputs: [
      { name: "operator", type: "address" },
      { name: "tokenId", type: "uint256" },
    ],
    name: "ERC721InsufficientApproval",
    type: "error",
  },
  { inputs: [{ name: "approver", type: "address" }], name: "ERC721InvalidApprover", type: "error" },
  { inputs: [{ name: "operator", type: "address" }], name: "ERC721InvalidOperator", type: "error" },
  { inputs: [{ name: "owner", type: "address" }], name: "ERC721InvalidOwner", type: "error" },
  { inputs: [{ name: "receiver", type: "address" }], name: "ERC721InvalidReceiver", type: "error" },
  { inputs: [{ name: "sender", type: "address" }], name: "ERC721InvalidSender", type: "error" },
  { inputs: [{ name: "tokenId", type: "uint256" }], name: "ERC721NonexistentToken", type: "error" },
  { inputs: [], name: "FailedCall", type: "error" },
  { inputs: [], name: "InvalidInitialization", type: "error" },
  { inputs: [], name: "NotInitializing", type: "error" },
  { inputs: [{ name: "owner", type: "address" }], name: "OwnableInvalidOwner", type: "error" },
  {
    inputs: [{ name: "account", type: "address" }],
    name: "OwnableUnauthorizedAccount",
    type: "error",
  },
  { inputs: [], name: "UUPSUnauthorizedCallContext", type: "error" },
  {
    inputs: [{ name: "slot", type: "bytes32" }],
    name: "UUPSUnsupportedProxiableUUID",
    type: "error",
  },
  {
    anonymous: false,
    inputs: [
      { indexed: true, name: "agentId", type: "uint256" },
      { indexed: false, name: "agentURI", type: "string" },
      { indexed: true, name: "owner", type: "address" },
    ],
    name: "Registered",
    type: "event",
  },
  {
    inputs: [{ name: "owner", type: "address" }],
    name: "balanceOf",
    outputs: [{ name: "", type: "uint256" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "agentId", type: "uint256" }],
    name: "getAgentWallet",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [],
    name: "name",
    outputs: [{ name: "", type: "string" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "tokenId", type: "uint256" }],
    name: "ownerOf",
    outputs: [{ name: "", type: "address" }],
    stateMutability: "view",
    type: "function",
  },
  {
    inputs: [{ name: "agentURI", type: "string" }],
    name: "register",
    outputs: [{ name: "agentId", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [
      { name: "agentId", type: "uint256" },
      { name: "newURI", type: "string" },
    ],
    name: "setAgentURI",
    outputs: [],
    stateMutability: "nonpayable",
    type: "function",
  },
  {
    inputs: [{ name: "tokenId", type: "uint256" }],
    name: "tokenURI",
    outputs: [{ name: "", type: "string" }],
    stateMutability: "view",
    type: "function",
  },
] as const;
