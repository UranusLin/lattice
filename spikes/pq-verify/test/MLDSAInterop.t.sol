// SPDX-License-Identifier: MIT
pragma solidity ^0.8.25;

import {Test, console} from "forge-std/Test.sol";
import {ZKNOX_dilithium} from "ethdilithium/ZKNOX_dilithium.sol";
import {ZKNOX_dilithium65} from "ethdilithium/ZKNOX_dilithium65.sol";
import {PQKeyVaultProbe, IPQVerifier} from "../src/PQKeyVaultProbe.sol";

// End-to-end: noble/post-quantum 0.7.1 signatures (fixtures/*.json) verified by
// ZKNOX ETHDILITHIUM (mldsa87 @ d46aa70) compiled for evm cancun.
contract MLDSAInteropTest is Test {
    bytes4 constant OK = IPQVerifier.verify.selector;
    bytes4 constant FAIL = 0xFFFFFFFF;

    address helper;
    IPQVerifier v44;
    IPQVerifier v65;

    struct Fx {
        bytes expandedKey;
        bytes32 digest;
        bytes signature;
        bytes context;
        bytes signatureWithContext;
    }

    function _fx(string memory file) internal view returns (Fx memory f) {
        string memory j = vm.readFile(string.concat("fixtures/", file));
        f.expandedKey = vm.parseJsonBytes(j, ".expandedKey");
        f.digest = vm.parseJsonBytes32(j, ".digest");
        f.signature = vm.parseJsonBytes(j, ".signature");
        f.context = vm.parseJsonBytes(j, ".context");
        f.signatureWithContext = vm.parseJsonBytes(j, ".signatureWithContext");
    }

    function _deployHelper() internal returns (address h, uint256 gasUsed) {
        bytes memory runtime = vm.parseBytes(vm.readFile("lib/ETHDILITHIUM/test/f1600_170.hex"));
        bytes memory initCode = abi.encodePacked(hex"61", uint16(runtime.length), hex"8061000b5f395ff3", runtime);
        uint256 g = gasleft();
        assembly {
            h := create(0, add(initCode, 32), mload(initCode))
        }
        gasUsed = g - gasleft();
        require(h != address(0), "helper CREATE failed");
        console.log("helper runtime bytes", runtime.length, "initcode bytes", initCode.length);
    }

    function setUp() public {
        (helper,) = _deployHelper();
        v44 = IPQVerifier(address(new ZKNOX_dilithium(helper)));
        v65 = IPQVerifier(address(new ZKNOX_dilithium65(helper)));
    }

    // ---------- correctness ----------

    function _checkAll(IPQVerifier v, Fx memory f, uint256 cLen, uint256 zLen) internal view {
        // valid: pure ML-DSA, empty context, through ISigVerifier.verify(pk, bytes32, sig)
        assertEq(v.verify(f.expandedKey, f.digest, f.signature), OK, "valid sig rejected");

        // (i) flipped message bit
        assertEq(v.verify(f.expandedKey, f.digest ^ bytes32(uint256(1)), f.signature), FAIL, "msg bit flip accepted");

        // (ii) flipped signature byte: in c~, in z, in h
        uint256[3] memory pos = [uint256(5), cLen + zLen / 2, f.signature.length - 10];
        for (uint256 k = 0; k < 3; k++) {
            bytes memory s = bytes.concat(f.signature);
            s[pos[k]] = s[pos[k]] ^ 0x01;
            assertEq(v.verify(f.expandedKey, f.digest, s), FAIL, "sig byte flip accepted");
        }

        // context: a ctx-signed sig must fail through the empty-ctx entry point ...
        assertEq(v.verify(f.expandedKey, f.digest, f.signatureWithContext), FAIL, "ctx sig accepted w/o ctx");
    }

    function test_mldsa44_interop() public view {
        Fx memory f = _fx("mldsa44.json");
        _checkAll(v44, f, 32, 2304);
        // ... and pass through verify(pk, bytes m, sig, bytes ctx)
        assertTrue(
            ZKNOX_dilithium(address(v44)).verify(f.expandedKey, abi.encodePacked(f.digest), f.signatureWithContext, f.context)
        );
        assertFalse(
            ZKNOX_dilithium(address(v44)).verify(f.expandedKey, abi.encodePacked(f.digest), f.signature, f.context)
        );
    }

    function test_mldsa65_interop() public view {
        Fx memory f = _fx("mldsa65.json");
        _checkAll(v65, f, 48, 3200);
        assertTrue(
            ZKNOX_dilithium65(address(v65)).verify(f.expandedKey, abi.encodePacked(f.digest), f.signatureWithContext, f.context)
        );
    }

    // ---------- gas / size measurements ----------

    function _calldataGas(bytes memory data) internal pure returns (uint256 standard, uint256 floor_) {
        uint256 z;
        for (uint256 i = 0; i < data.length; i++) {
            if (data[i] == 0) z++;
        }
        uint256 nz = data.length - z;
        standard = 21000 + 4 * z + 16 * nz; // intrinsic, pre-7623 pricing
        floor_ = 21000 + 10 * (z + 4 * nz); // EIP-7623 floor
    }

    function _report(string memory label, bytes memory data, uint256 execGas) internal pure {
        (uint256 std_, uint256 fl) = _calldataGas(data);
        uint256 tx_ = std_ + execGas;
        if (fl > tx_) tx_ = fl;
        console.log(label);
        console.log("  calldata bytes          ", data.length);
        console.log("  exec gas (call frame)   ", execGas);
        console.log("  intrinsic (21000+data)  ", std_);
        console.log("  EIP-7623 floor          ", fl);
        console.log("  est. total tx gas       ", tx_);
    }

    function _measureDirect(string memory label, IPQVerifier v, Fx memory f) internal {
        bytes memory data = abi.encodeCall(IPQVerifier.verify, (f.expandedKey, f.digest, f.signature));
        uint256 g = gasleft();
        bytes4 r = v.verify(f.expandedKey, f.digest, f.signature); // high-level call: frame gas only
        uint256 used = g - gasleft();
        require(r == OK, "verify failed");
        _report(label, data, used);
    }

    function _measureProbe(string memory label, IPQVerifier v, Fx memory f) internal {
        uint256 g = gasleft();
        PQKeyVaultProbe probe = new PQKeyVaultProbe(v, f.expandedKey);
        console.log(label, "probe deploy gas (SSTORE2 key, constructor)", g - gasleft());
        bytes memory data = abi.encodeCall(PQKeyVaultProbe.isValid, (f.digest, f.signature));
        g = gasleft();
        bool r = probe.isValid(f.digest, f.signature);
        uint256 used = g - gasleft();
        require(r, "probe verify failed");
        _report(string.concat(label, " via SSTORE2-key probe"), data, used);
    }

    function test_gas_report() public {
        (, uint256 hg) = _deployHelper();
        console.log("deploy gas: F1600 helper (depth-1 CREATE; forge charges it like a tx, incl. intrinsic)", hg);
        uint256 g = gasleft();
        new ZKNOX_dilithium(helper);
        console.log("deploy gas: ZKNOX_dilithium (depth-1 CREATE, tx-like)", g - gasleft());
        g = gasleft();
        new ZKNOX_dilithium65(helper);
        console.log("deploy gas: ZKNOX_dilithium65 (depth-1 CREATE, tx-like)", g - gasleft());

        _measureDirect("ML-DSA-44 direct (key in calldata)", v44, _fx("mldsa44.json"));
        _measureDirect("ML-DSA-65 direct (key in calldata)", v65, _fx("mldsa65.json"));
    }

    function test_gas_probe44() public {
        _measureProbe("ML-DSA-44", v44, _fx("mldsa44.json"));
    }

    function test_gas_probe65() public {
        _measureProbe("ML-DSA-65", v65, _fx("mldsa65.json"));
    }
}
