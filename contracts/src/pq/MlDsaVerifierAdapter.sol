// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IPqVerifier} from "../IPqVerifier.sol";
import {MlDsaKeyStore} from "./MlDsaKeyStore.sol";

/// @notice The ISigVerifier entry point of the ZKNOX ML-DSA verifiers (lib/ETHDILITHIUM, ZKNOX_dilithium for
/// ML-DSA-44, ZKNOX_dilithium65 for ML-DSA-65). It verifies FIPS 204 pure ML-DSA with an empty context:
/// M' = 0x00 || 0x00 || m. Returns its own selector on success and 0xFFFFFFFF on failure.
interface IZknoxMlDsa {
    function verify(bytes calldata pk, bytes32 m, bytes calldata signature) external view returns (bytes4);
}

/// @notice IPqVerifier over a ZKNOX ML-DSA verifier. `keyRef` is a sealed MlDsaKeyStore holding the owner's expanded
/// public key. The security level (ML-DSA-44 or -65) is the one of `verifier`; the key in the store must match it.
contract MlDsaVerifierAdapter is IPqVerifier {
    IZknoxMlDsa public immutable verifier;

    constructor(IZknoxMlDsa verifier_) {
        verifier = verifier_;
    }

    /// @notice True iff `sig` is a valid ML-DSA signature (empty context) over `digest` by the key in `keyRef`.
    /// @dev Reverts only if `keyRef` is not a sealed key store. A malformed signature or key, or a revert inside the
    /// verifier, gives false.
    function verify(address keyRef, bytes32 digest, bytes calldata sig) external view returns (bool) {
        bytes memory pk = MlDsaKeyStore(keyRef).read();
        try verifier.verify(pk, digest, sig) returns (bytes4 r) {
            return r == IZknoxMlDsa.verify.selector;
        } catch {
            return false;
        }
    }
}
