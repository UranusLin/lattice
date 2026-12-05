/** ABIs the agent and the dashboard use. The vault ABI is generated (see vault-abi.ts). */
import { parseAbi } from "viem";

export { vaultAbi } from "./vault-abi";

/** Chainlink AggregatorV3Interface subset (proxy). */
export const aggregatorV3Abi = parseAbi([
  "function decimals() view returns (uint8)",
  "function description() view returns (string)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
  "function getRoundData(uint80 _roundId) view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/**
 * SaucerSwap V2 QuoterV2 (Uniswap V3 QuoterV2 shape). The quote functions are not `view`: they
 * revert internally to return the result, so call them with `eth_call` / `simulateContract`.
 */
export const quoterV2Abi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

/** ERC-20 subset (HTS tokens expose it through their facade). */
export const erc20Abi = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function decimals() view returns (uint8)",
  "function symbol() view returns (string)",
]);
