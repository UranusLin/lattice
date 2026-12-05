/**
 * The vault's PQ digests, rebuilt in the browser from what the page shows, so the owner never signs
 * an opaque value. Mirrors contracts/src/Vault.sol:
 *   _digest(tag, payloadHash) = keccak256(abi.encode(tag, block.chainid, address(this), pqNonce, payloadHash))
 *   approveDigest(id)        payload = keccak256(abi.encode(id, keccak256(abi.encode(trade))))
 *   setPolicyDigest(p)       payload = keccak256(abi.encode(p))
 *   unpauseDigest()          payload = keccak256(abi.encode())  (= keccak256 of empty bytes)
 *   allowTokenDigest(...)    payload = keccak256(abi.encode(token, fee, maxInPerTrade, dailyInLimit))
 *   setAgentDigest(a, exp)   payload = keccak256(abi.encode(agent, expiry))
 * Tags are keccak256 of the ASCII tag names.
 */
import { encodeAbiParameters, keccak256, stringToBytes, type Address, type Hex } from "viem";

export const TAGS = {
  approve: keccak256(stringToBytes("LATTICE_APPROVE")),
  setPolicy: keccak256(stringToBytes("LATTICE_SET_POLICY")),
  setAgent: keccak256(stringToBytes("LATTICE_SET_AGENT")),
  withdraw: keccak256(stringToBytes("LATTICE_WITHDRAW")),
  unpause: keccak256(stringToBytes("LATTICE_UNPAUSE")),
  allowToken: keccak256(stringToBytes("LATTICE_ALLOW_TOKEN")),
} as const;

export type TradeFields = {
  tokenIn: Address;
  tokenOut: Address;
  fee: number | bigint;
  amountIn: bigint;
  minOut: bigint;
  deadline: bigint;
};

export type PolicyFields = {
  maxPerTrade: bigint;
  dailyLimit: bigint;
  maxSlippageBps: number;
  cooldown: number;
};

export type DigestContext = { chainId: bigint; vault: Address; nonce: bigint };

const TRADE_TUPLE = [
  {
    type: "tuple",
    components: [
      { name: "tokenIn", type: "address" },
      { name: "tokenOut", type: "address" },
      { name: "fee", type: "uint24" },
      { name: "amountIn", type: "uint256" },
      { name: "minOut", type: "uint256" },
      { name: "deadline", type: "uint64" },
    ],
  },
] as const;

const POLICY_TUPLE = [
  {
    type: "tuple",
    components: [
      { name: "maxPerTrade", type: "uint256" },
      { name: "dailyLimit", type: "uint256" },
      { name: "maxSlippageBps", type: "uint16" },
      { name: "cooldown", type: "uint32" },
    ],
  },
] as const;

export function vaultDigest(tag: Hex, ctx: DigestContext, payloadHash: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [
        { type: "bytes32" },
        { type: "uint256" },
        { type: "address" },
        { type: "uint256" },
        { type: "bytes32" },
      ],
      [tag, ctx.chainId, ctx.vault, ctx.nonce, payloadHash],
    ),
  );
}

export function tradeHash(t: TradeFields): Hex {
  return keccak256(
    encodeAbiParameters(TRADE_TUPLE, [
      {
        tokenIn: t.tokenIn,
        tokenOut: t.tokenOut,
        fee: Number(t.fee),
        amountIn: t.amountIn,
        minOut: t.minOut,
        deadline: t.deadline,
      },
    ]),
  );
}

export function approveDigest(ctx: DigestContext, id: bigint, trade: TradeFields): Hex {
  const payload = keccak256(
    encodeAbiParameters([{ type: "uint256" }, { type: "bytes32" }], [id, tradeHash(trade)]),
  );
  return vaultDigest(TAGS.approve, ctx, payload);
}

export function setPolicyDigest(ctx: DigestContext, p: PolicyFields): Hex {
  return vaultDigest(TAGS.setPolicy, ctx, keccak256(encodeAbiParameters(POLICY_TUPLE, [p])));
}

export function unpauseDigest(ctx: DigestContext): Hex {
  return vaultDigest(TAGS.unpause, ctx, keccak256("0x"));
}

export function setAgentDigest(ctx: DigestContext, agent: Address, expiry: bigint): Hex {
  return vaultDigest(
    TAGS.setAgent,
    ctx,
    keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint64" }], [agent, expiry])),
  );
}

export function allowTokenDigest(
  ctx: DigestContext,
  token: Address,
  fee: number,
  maxInPerTrade: bigint,
  dailyInLimit: bigint,
): Hex {
  return vaultDigest(
    TAGS.allowToken,
    ctx,
    keccak256(
      encodeAbiParameters(
        [{ type: "address" }, { type: "uint24" }, { type: "uint256" }, { type: "uint256" }],
        [token, fee, maxInPerTrade, dailyInLimit],
      ),
    ),
  );
}
