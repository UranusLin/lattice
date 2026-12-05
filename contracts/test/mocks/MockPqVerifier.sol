// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "../../src/IPqVerifier.sol";

/// @dev Accepts iff keyRef is the configured key and sig is exactly the digest bytes, so tests prove digest binding.
contract MockPqVerifier is IPqVerifier {
    address public immutable key;

    constructor(address key_) {
        key = key_;
    }

    function verify(address keyRef, bytes32 digest, bytes calldata sig) external view returns (bool) {
        return keyRef == key && keccak256(sig) == keccak256(abi.encodePacked(digest));
    }
}
