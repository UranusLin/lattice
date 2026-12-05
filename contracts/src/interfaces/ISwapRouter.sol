// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Subset of the SaucerSwap V2 SwapRouter (Uniswap V3 style periphery) used by the vault.
interface ISwapRouter {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 deadline;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    /// @notice Swaps `amountIn` of the first token in `path` for as much as possible of the last.
    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);

    /// @notice Calls several router functions in one transaction (delegatecall to self).
    function multicall(bytes[] calldata data) external payable returns (bytes[] memory results);

    /// @notice Unwraps the router's WHBAR balance and sends the HBAR to `recipient`.
    function unwrapWHBAR(uint256 amountMinimum, address recipient) external payable;

    /// @notice Returns any HBAR left in the router to the caller.
    function refundETH() external payable;
}
