/**
 * ERC-8004 agent registration file (schema: ERC8004SPEC.md in https://github.com/erc-8004/erc-8004-contracts,
 * "Agent URI and Agent Registration File"). The `ENS` service entry carries the agent's ENS name, which
 * is the registry-side half of the ENSIP-25 two-way link.
 */
import { getAddress } from "viem";
import { encodeEvm } from "../erc7930";
import { agentName, type EnsConfig } from "./config";
import { ERC8004_HEDERA_TESTNET } from "./contracts";

export const REGISTRATION_TYPE = "https://eips.ethereum.org/EIPS/eip-8004#registration-v1";

export type RegistrationService = { name: string; endpoint: string; version?: string };

export type RegistrationFile = {
  type: typeof REGISTRATION_TYPE;
  name: string;
  description: string;
  image?: string;
  services: RegistrationService[];
  x402Support: boolean;
  active: boolean;
  registrations: { agentId: number; agentRegistry: string }[];
  supportedTrust?: string[];
};

/** `eip155:<chainId>:<identityRegistry>` */
export function agentRegistryId(chainId: number, registry: string): string {
  return `eip155:${chainId}:${getAddress(registry)}`;
}

/** ERC-7930 of the Hedera testnet IdentityRegistry, used in the ENSIP-25 key. */
export const HEDERA_REGISTRY_7930 = encodeEvm(
  ERC8004_HEDERA_TESTNET.chainId,
  ERC8004_HEDERA_TESTNET.identityRegistry,
);

export function agentUri(cfg: Pick<EnsConfig, "siteUrl">): string {
  return `${cfg.siteUrl.replace(/\/+$/, "")}/agent.json`;
}

/** Render the registration file served at `agentUri(cfg)`. `registrations` is empty until the agent id is known. */
export function renderRegistrationFile(cfg: EnsConfig): RegistrationFile {
  const ens = agentName(cfg);
  const services: RegistrationService[] = [{ name: "web", endpoint: cfg.siteUrl }];
  if (cfg.mcpEndpoint) services.push({ name: "MCP", endpoint: cfg.mcpEndpoint });
  services.push({ name: "ENS", endpoint: ens, version: "v1" });
  const file: RegistrationFile = {
    type: REGISTRATION_TYPE,
    name: cfg.erc8004.name ?? ens,
    description: cfg.erc8004.description ?? cfg.agentContext,
    services,
    x402Support: false,
    active: true,
    registrations: [],
  };
  if (cfg.erc8004.image) file.image = cfg.erc8004.image;
  if (cfg.erc8004.agentId !== undefined) {
    const id = Number(cfg.erc8004.agentId);
    if (!Number.isSafeInteger(id))
      throw new Error(`agent id too large for JSON number: ${cfg.erc8004.agentId}`);
    file.registrations.push({
      agentId: id,
      agentRegistry: agentRegistryId(
        ERC8004_HEDERA_TESTNET.chainId,
        ERC8004_HEDERA_TESTNET.identityRegistry,
      ),
    });
  }
  return file;
}
