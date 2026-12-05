// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {ZKNOX_dilithium} from "ethdilithium/ZKNOX_dilithium.sol";
import {ZKNOX_dilithium65} from "ethdilithium/ZKNOX_dilithium65.sol";
import {MlDsaVerifierAdapter, IZknoxMlDsa} from "../src/pq/MlDsaVerifierAdapter.sol";

/// @notice Deploys the shared post-quantum verification stack for one ML-DSA level:
///   1. the Keccak-f[1600] helper (raw runtime lib/ETHDILITHIUM/test/f1600_170.hex), unless F1600_HELPER is set;
///   2. the ZKNOX verifier for PQ_LEVEL (65 = ZKNOX_dilithium65, default; 44 = ZKNOX_dilithium);
///   3. MlDsaVerifierAdapter over that verifier.
/// The owner's key store (MlDsaKeyStore + append chunks + seal) is per vault and deployed separately.
/// Env: PQ_LEVEL (44 | 65, default 65), F1600_HELPER (optional, reuse an existing helper).
/// Not run yet. Example: forge script script/DeployPq.s.sol --rpc-url $HEDERA_RPC_URL --broadcast --slow
contract DeployPq is Script {
    bytes32 internal constant F1600_CODEHASH = 0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b;

    function run() external returns (address helper, address verifier, address adapter) {
        uint256 level = vm.envOr("PQ_LEVEL", uint256(65));
        require(level == 44 || level == 65, "PQ_LEVEL must be 44 or 65");
        helper = vm.envOr("F1600_HELPER", address(0));

        vm.startBroadcast();
        if (helper == address(0)) {
            bytes memory runtime = vm.parseBytes(vm.readFile("lib/ETHDILITHIUM/test/f1600_170.hex"));
            bytes memory initCode = abi.encodePacked(hex"61", uint16(runtime.length), hex"8061000b5f395ff3", runtime);
            assembly ("memory-safe") {
                helper := create(0, add(initCode, 32), mload(initCode))
            }
            require(helper != address(0), "helper CREATE failed");
        }
        require(helper.codehash == F1600_CODEHASH, "unexpected F1600 helper code hash");

        verifier = level == 65 ? address(new ZKNOX_dilithium65(helper)) : address(new ZKNOX_dilithium(helper));
        adapter = address(new MlDsaVerifierAdapter(IZknoxMlDsa(verifier)));
        vm.stopBroadcast();

        console.log("ML-DSA level", level);
        console.log("F1600 helper", helper);
        console.log("ZKNOX verifier", verifier);
        console.log("MlDsaVerifierAdapter", adapter);
    }
}
