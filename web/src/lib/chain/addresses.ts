/**
 * Hedera testnet addresses. Every value can be overridden by the env var named next to it.
 *
 * Source: ethglobal-research/hedera.md (2026-12-02), which took them from
 * - SaucerSwap: https://docs.saucerswap.finance/developers/contracts.md (§4.1, confirmed on the mirror node);
 * - Chainlink: the Hedera scaffold template + Chainlink's feed directory
 *   https://reference-data-directory.vercel.app/feeds-hedera-testnet.json (§4.4, called live).
 */
import { getAddress, type Address } from "viem";
import { entityIdToAddress } from "./hedera";

function pick(envName: string, fallback: Address): Address {
  const v = typeof process !== "undefined" ? process.env?.[envName] : undefined;
  if (!v) return getAddress(fallback);
  return /^\d+\.\d+\.\d+$/.test(v) ? entityIdToAddress(v) : getAddress(v);
}

export type Addresses = {
  /** SaucerSwap V2 SwapRouter `0.0.1414040`. */
  swapRouter: Address;
  /** SaucerSwap V2 QuoterV2 `0.0.1390002`. */
  quoterV2: Address;
  /** WHBAR HTS token `0.0.15058` (the path token for HBAR legs; NOT the WHBAR contract 0.0.15057). */
  whbar: Address;
  /** Test USDC `0.0.5449` (6 decimals). */
  usdc: Address;
  /** Chainlink HBAR/USD proxy (8 decimals). */
  chainlinkHbarUsd: Address;
};

export function addresses(): Addresses {
  return {
    swapRouter: pick("SAUCER_ROUTER", "0x0000000000000000000000000000000000159398"),
    quoterV2: pick("SAUCER_QUOTER", "0x00000000000000000000000000000000001535b2"),
    whbar: pick("WHBAR_TOKEN", "0x0000000000000000000000000000000000003ad2"),
    usdc: pick("USDC_TOKEN", "0x0000000000000000000000000000000000001549"),
    chainlinkHbarUsd: pick("CHAINLINK_HBAR_USD", "0x59bC155EB6c6C415fE43255aF66EcF0523c92B4a"),
  };
}

/** Pool fee tier of the USDC/HBAR pool (`0.0.9283328`, fee 3000), overridable by POOL_FEE. */
export function poolFee(): number {
  const v = typeof process !== "undefined" ? process.env?.POOL_FEE : undefined;
  const n = v ? Number(v) : 3000;
  if (!Number.isInteger(n) || n <= 0 || n >= 2 ** 24) throw new Error("POOL_FEE must be a uint24");
  return n;
}

export const USDC_DECIMALS = 6;
export const HBAR_DECIMALS = 8;
