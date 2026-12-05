/**
 * Shapes of the public JSON files the ENS scripts read and write. No secrets live in any of them.
 *
 * - `ens.config.json` (see web/ens.config.example.json): names, site, HCS topic, ERC-8004 agent id.
 * - `agent-public.json`: the agent's public keys, written by another script.
 * - `agent-consent.json`: the agent's ENSIP-28 consent, written by ens-consent.
 */
import { getAddress, isAddress, isHex, keccak256, type Address, type Hex } from "viem";
import { z } from "zod";
import { PQ_SIZES, fromBase64 } from "../pq";

const address = z
  .string()
  .refine((s) => isAddress(s, { strict: false }), "invalid address")
  .transform((s) => getAddress(s));
const hex = z
  .string()
  .refine((s) => isHex(s, { strict: true }), "invalid hex")
  .transform((s) => s as Hex);

export const ensConfigSchema = z.object({
  /** Parent `.eth` label, without `.eth` (5+ characters costs about 8 MockUSDC per year). */
  parentLabel: z.string().min(1),
  /** Agent sublabel: the agent name is `<agentLabel>.<parentLabel>.eth`. */
  agentLabel: z.string().min(1),
  /** Public site; `agent-endpoint[web]` = siteUrl, ERC-8004 agentURI = `${siteUrl}/agent.json`. */
  siteUrl: z.url(),
  /** Free-form `agent-context` (ENSIP-26). */
  agentContext: z.string().min(1),
  /** Only set when an MCP endpoint is actually served. */
  mcpEndpoint: z.url().optional(),
  hedera: z.object({
    network: z.enum(["testnet", "mainnet"]).default("testnet"),
    /** HCS topic of the decision log, e.g. 0.0.123456; empty until created. */
    topicId: z
      .string()
      .regex(/^\d+\.\d+\.\d+$/)
      .optional(),
    /** Vault contract on Hedera testnet; published as text `agent-vault` = `eip155:296:<vault>`. */
    vault: address.optional(),
  }),
  /** ERC-20 tokens listed after native HBAR in `payment-preference`, all on Hedera testnet (296). */
  paymentTokens: z.array(address).default([]),
  erc8004: z
    .object({
      /** Set after erc8004-register prints it. */
      agentId: z.string().regex(/^\d+$/).optional(),
      name: z.string().optional(),
      description: z.string().optional(),
      image: z.url().optional(),
    })
    .default({}),
});
export type EnsConfig = z.infer<typeof ensConfigSchema>;

export const agentPublicSchema = z
  .object({
    alg: z.literal("ML-DSA-65"),
    publicKey: z.string(),
    address: address.optional(),
    /** Spelling used by the key-generation script; accepted as an alias of `address`. */
    agentAddress: address.optional(),
    publicKeyKeccak256: hex.optional(),
  })
  .refine((p) => p.address ?? p.agentAddress, "address (or agentAddress) is required")
  .refine(
    (p) => !p.address || !p.agentAddress || p.address === p.agentAddress,
    "address and agentAddress differ",
  );

export type AgentPublic = { alg: "ML-DSA-65"; publicKey: Uint8Array; address: Address };

/**
 * Validate `agent-public.json`: `{ alg: 'ML-DSA-65', publicKey: '<base64>', address: '0x…' }`.
 * `agentAddress` is accepted for `address`; `publicKeyKeccak256`, when present, must match the key.
 */
export function parseAgentPublic(json: unknown): AgentPublic {
  const p = agentPublicSchema.parse(json);
  const publicKey = fromBase64(p.publicKey);
  if (publicKey.length !== PQ_SIZES["ML-DSA-65"].publicKey) {
    throw new Error(
      `agent-public.json: ML-DSA-65 public key must be ${PQ_SIZES["ML-DSA-65"].publicKey} bytes, got ${publicKey.length}`,
    );
  }
  if (
    p.publicKeyKeccak256 &&
    keccak256(publicKey).toLowerCase() !== p.publicKeyKeccak256.toLowerCase()
  ) {
    throw new Error("agent-public.json: publicKeyKeccak256 does not match publicKey");
  }
  return { alg: p.alg, publicKey, address: (p.address ?? p.agentAddress) as Address };
}

export const agentConsentSchema = z.object({
  standard: z.literal("ENSIP-28"),
  name: z.string(),
  node: hex,
  nameChainId: z.number().int(),
  accountChainId: z.number().int(),
  account: address,
  expiresAt: z.string().regex(/^\d+$/),
  signature: hex,
});
export type AgentConsent = z.infer<typeof agentConsentSchema>;

export function agentName(cfg: Pick<EnsConfig, "agentLabel" | "parentLabel">): string {
  return `${cfg.agentLabel}.${cfg.parentLabel}.eth`;
}

export function parentName(cfg: Pick<EnsConfig, "parentLabel">): string {
  return `${cfg.parentLabel}.eth`;
}
