// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test} from "forge-std/Test.sol";
import {MlDsaKeyStore} from "../../src/pq/MlDsaKeyStore.sol";
import {MlDsaVerifierAdapter, IZknoxMlDsa} from "../../src/pq/MlDsaVerifierAdapter.sol";

/// @dev Shared setup: the real ZKNOX verifiers (deployed from their artifacts, which are built with the "pq" compiler
/// profile), the Keccak helper, key stores filled from the noble fixtures in test/fixtures (regenerate with
/// `cd script/gen-fixtures && pnpm install && node gen.ts`).
abstract contract PqTestBase is Test {
    uint256 internal constant CHUNK = 12_000;

    struct Fx {
        bytes expandedKey;
        bytes32 expandedKeyHash;
        bytes32 digest;
        bytes signature;
        bytes32 setAgentDigest;
        bytes setAgentSignature;
        bytes32 approveDigest;
        bytes approveSignature;
    }

    function _fx(string memory file) internal view returns (Fx memory f) {
        string memory j = vm.readFile(string.concat("test/fixtures/", file));
        f.expandedKey = vm.parseJsonBytes(j, ".expandedKey");
        f.expandedKeyHash = vm.parseJsonBytes32(j, ".expandedKeyHash");
        f.digest = vm.parseJsonBytes32(j, ".digest");
        f.signature = vm.parseJsonBytes(j, ".signature");
        f.setAgentDigest = vm.parseJsonBytes32(j, ".setAgentDigest");
        f.setAgentSignature = vm.parseJsonBytes(j, ".setAgentSignature");
        f.approveDigest = vm.parseJsonBytes32(j, ".approveDigest");
        f.approveSignature = vm.parseJsonBytes(j, ".approveSignature");
    }

    function _deployHelper() internal returns (address h) {
        bytes memory runtime = vm.parseBytes(vm.readFile("lib/ETHDILITHIUM/test/f1600_170.hex"));
        bytes memory initCode = abi.encodePacked(hex"61", uint16(runtime.length), hex"8061000b5f395ff3", runtime);
        assembly ("memory-safe") {
            h := create(0, add(initCode, 32), mload(initCode))
        }
        require(h != address(0), "helper CREATE failed");
    }

    function _deployVerifier(uint256 level, address helper) internal returns (IZknoxMlDsa) {
        string memory art =
            level == 65 ? "ZKNOX_dilithium65.sol:ZKNOX_dilithium65" : "ZKNOX_dilithium.sol:ZKNOX_dilithium";
        return IZknoxMlDsa(deployCode(art, abi.encode(helper)));
    }

    function _deployAdapter(uint256 level) internal returns (MlDsaVerifierAdapter) {
        return new MlDsaVerifierAdapter(_deployVerifier(level, _deployHelper()));
    }

    /// Unsealed store with the whole key appended.
    function _filledStore(Fx memory f) internal returns (MlDsaKeyStore s) {
        s = new MlDsaKeyStore(f.expandedKeyHash, uint32(f.expandedKey.length));
        for (uint256 off = 0; off < f.expandedKey.length; off += CHUNK) {
            uint256 end = off + CHUNK > f.expandedKey.length ? f.expandedKey.length : off + CHUNK;
            s.append(_slice(f.expandedKey, off, end));
        }
    }

    function _sealedStore(Fx memory f) internal returns (MlDsaKeyStore s) {
        s = _filledStore(f);
        s.seal();
    }

    function _slice(bytes memory b, uint256 from, uint256 to) internal pure returns (bytes memory out) {
        out = new bytes(to - from);
        assembly ("memory-safe") {
            mcopy(add(out, 32), add(add(b, 32), from), sub(to, from))
        }
    }
}
