// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {SSTORE2} from "sstore2/SSTORE2.sol";
import {ZKNOX_dilithium} from "ethdilithium/ZKNOX_dilithium.sol";
import {ZKNOX_dilithium65} from "ethdilithium/ZKNOX_dilithium65.sol";

interface IPQVerifier {
    function verify(bytes calldata pk, bytes32 m, bytes calldata signature) external view returns (bytes4);
}

/// @notice Spike-only probe of the "realistic" call shape: the vault keeps the
///         expanded ML-DSA key on chain (SSTORE2 chunks, written once) and only
///         the 32-byte digest + raw FIPS 204 signature travel in the tx.
///         Not a vault; no access control.
contract PQKeyVaultProbe {
    IPQVerifier public immutable verifier;
    address[] public keyChunks;

    // SSTORE2 data must fit in one contract (24,576 - 1 STOP prefix byte).
    uint256 internal constant CHUNK = 24_000;

    constructor(IPQVerifier verifier_, bytes memory expandedKey) {
        verifier = verifier_;
        for (uint256 off = 0; off < expandedKey.length; off += CHUNK) {
            uint256 end = off + CHUNK > expandedKey.length ? expandedKey.length : off + CHUNK;
            bytes memory part = new bytes(end - off);
            assembly ("memory-safe") {
                mcopy(add(part, 32), add(add(expandedKey, 32), off), mload(part))
            }
            keyChunks.push(SSTORE2.write(part));
        }
    }

    function loadKey() public view returns (bytes memory key) {
        uint256 n = keyChunks.length;
        for (uint256 i = 0; i < n; i++) {
            key = bytes.concat(key, SSTORE2.read(keyChunks[i]));
        }
    }

    function isValid(bytes32 digest, bytes calldata signature) external view returns (bool) {
        return verifier.verify(loadKey(), digest, signature) == IPQVerifier.verify.selector;
    }
}
