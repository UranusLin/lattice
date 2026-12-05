// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {ISwapRouter} from "../../src/interfaces/ISwapRouter.sol";
import {MockERC20} from "./MockERC20.sol";
import {Vault} from "../../src/Vault.sol";

/// @dev Uniswap-V3-periphery-shaped router. Path tokens equal to `whbar` are native HBAR.
/// Token output is paid from the router's own token balance; HBAR output is credited as "WHBAR held by the router"
/// and paid out in unwrapWHBAR from the router's HBAR balance.
contract MockRouter is ISwapRouter {
    enum Mode {
        Normal,
        UnderDeliver, // pays minOut - 1 and skips its own minimum checks
        Misdirect, // pays the full amount to `thief` instead of the requested recipient (skips unwrap minimum)
        Reenter, // calls back into the vault during exactInput
        PartialSpend // spends only half of amountIn (leftover allowance / HBAR for refundETH)
    }

    address public immutable whbar;
    uint256 public rateNum = 1;
    uint256 public rateDen = 1;
    Mode public mode;
    address public thief = address(0xBEEF);

    // recorded inputs of the last exactInput / unwrap
    bytes public lastPath;
    address public lastRecipient;
    uint256 public lastAmountIn;
    uint256 public lastMinOut;
    uint256 public lastDeadline;
    uint256 public lastValue;
    uint256 public lastAllowanceSeen;
    address public lastUnwrapRecipient;
    uint256 public lastUnwrapMin;
    uint256 public multicallCount;
    uint256 public refundCount;
    uint256 public lastSpent;

    uint256 public unspentHbar;

    uint256 public whbarHeld;

    Vault.Trade internal _reenterTrade;

    constructor(address whbar_) {
        whbar = whbar_;
    }

    receive() external payable {}

    function setRate(uint256 num, uint256 den) external {
        rateNum = num;
        rateDen = den;
    }

    function setMode(Mode m) external {
        mode = m;
    }

    function setReenterTrade(Vault.Trade calldata t) external {
        _reenterTrade = t;
    }

    function exactInput(ExactInputParams calldata p) external payable returns (uint256 amountOut) {
        require(block.timestamp <= p.deadline, "Transaction too old");
        (address tokenIn, address tokenOut) = _ends(p.path);
        lastPath = p.path;
        lastRecipient = p.recipient;
        lastAmountIn = p.amountIn;
        lastMinOut = p.amountOutMinimum;
        lastDeadline = p.deadline;
        lastValue = msg.value;

        if (mode == Mode.Reenter) {
            Vault(payable(msg.sender)).rebalance(_reenterTrade, bytes32(0));
        }

        uint256 spent = mode == Mode.PartialSpend ? p.amountIn / 2 : p.amountIn;
        lastSpent = spent;
        if (tokenIn == whbar) {
            require(msg.value >= p.amountIn, "value < amountIn");
            unspentHbar += msg.value - spent;
        } else {
            lastAllowanceSeen = MockERC20(tokenIn).allowance(msg.sender, address(this));
            MockERC20(tokenIn).transferFrom(msg.sender, address(this), spent);
        }

        amountOut = spent * rateNum / rateDen;
        if (mode == Mode.UnderDeliver) amountOut = p.amountOutMinimum - 1;
        else require(amountOut >= p.amountOutMinimum, "Too little received");

        address to = mode == Mode.Misdirect ? thief : p.recipient;
        if (tokenOut == whbar) {
            if (to == address(this)) {
                whbarHeld += amountOut;
            } else {
                (bool ok,) = to.call{value: amountOut}("");
                require(ok, "hbar send failed");
            }
        } else {
            MockERC20(tokenOut).transfer(to, amountOut);
        }
    }

    function multicall(bytes[] calldata data) external payable returns (bytes[] memory results) {
        multicallCount++;
        results = new bytes[](data.length);
        for (uint256 i = 0; i < data.length; i++) {
            (bool ok, bytes memory ret) = address(this).delegatecall(data[i]);
            if (!ok) {
                assembly {
                    revert(add(ret, 32), mload(ret))
                }
            }
            results[i] = ret;
        }
    }

    function unwrapWHBAR(uint256 amountMinimum, address recipient) external payable {
        lastUnwrapRecipient = recipient;
        lastUnwrapMin = amountMinimum;
        uint256 amount = whbarHeld;
        if (mode == Mode.Normal) require(amount >= amountMinimum, "Insufficient WHBAR");
        whbarHeld = 0;
        if (amount > 0) {
            (bool ok,) = recipient.call{value: amount}("");
            require(ok, "hbar send failed");
        }
    }

    /// @dev Returns only HBAR sent in this call and left unspent (the mock's own HBAR is swap inventory).
    function refundETH() external payable {
        refundCount++;
        uint256 amount = unspentHbar;
        unspentHbar = 0;
        if (amount > 0) {
            (bool ok,) = msg.sender.call{value: amount}("");
            require(ok, "refund failed");
        }
    }

    function _ends(bytes memory path) internal pure returns (address a, address b) {
        require(path.length == 43, "path");
        assembly {
            a := shr(96, mload(add(path, 32)))
            b := shr(96, mload(add(path, 55)))
        }
    }
}
