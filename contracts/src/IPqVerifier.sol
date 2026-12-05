// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Post-quantum signature check the vault depends on. `keyRef` is opaque to the vault.
interface IPqVerifier {
    /// @notice True iff `sig` is a valid signature over `digest` by the key behind `keyRef`.
    function verify(address keyRef, bytes32 digest, bytes calldata sig) external view returns (bool);
}
