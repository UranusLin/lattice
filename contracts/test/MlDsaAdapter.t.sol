// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {console} from "forge-std/Test.sol";
import {PqTestBase} from "./pq/PqTestBase.sol";
import {MlDsaKeyStore} from "../src/pq/MlDsaKeyStore.sol";
import {MlDsaVerifierAdapter} from "../src/pq/MlDsaVerifierAdapter.sol";

/// Real ZKNOX verifiers + noble-signed fixtures (FIPS 204 pure ML-DSA, empty context).
contract MlDsaAdapterTest is PqTestBase {
    // ---------------------------------------------------------------- verify, both levels

    function _checkLevel(uint256 level, string memory file, string memory otherFile, uint256 cLen, uint256 zLen)
        internal
    {
        MlDsaVerifierAdapter adapter = _deployAdapter(level);
        Fx memory f = _fx(file);
        address key = address(_sealedStore(f));

        uint256 g = gasleft();
        bool ok = adapter.verify(key, f.digest, f.signature);
        uint256 used = g - gasleft();
        assertTrue(ok, "valid signature rejected");
        console.log("adapter.verify gas (call frame), ML-DSA level", level, used);

        // flipped digest bit
        assertFalse(adapter.verify(key, f.digest ^ bytes32(uint256(1)), f.signature), "digest flip");

        // flipped byte in c~, z, h
        uint256[3] memory pos = [uint256(3), cLen + zLen / 2, f.signature.length - 5];
        for (uint256 k = 0; k < 3; k++) {
            bytes memory s = bytes.concat(f.signature);
            s[pos[k]] ^= 0x01;
            assertFalse(adapter.verify(key, f.digest, s), "sig byte flip");
        }

        // truncated, empty, overlong
        assertFalse(adapter.verify(key, f.digest, _slice(f.signature, 0, f.signature.length - 1)), "truncated");
        assertFalse(adapter.verify(key, f.digest, ""), "empty");
        assertFalse(adapter.verify(key, f.digest, bytes.concat(f.signature, hex"00")), "overlong");

        // wrong key store (another sealed key of the same level)
        address other = address(_sealedStore(_fx(otherFile)));
        assertFalse(adapter.verify(other, f.digest, f.signature), "wrong key");
    }

    function test_mldsa65() public {
        _checkLevel(65, "mldsa65.json", "mldsa65-other.json", 48, 3200);
    }

    function test_mldsa44() public {
        _checkLevel(44, "mldsa44.json", "mldsa44-other.json", 32, 2304);
    }

    function test_keyOfOtherLevel_false() public {
        // a sealed ML-DSA-44 key handed to the ML-DSA-65 verifier: malformed key -> verifier reverts -> false
        MlDsaVerifierAdapter adapter = _deployAdapter(65);
        Fx memory f44 = _fx("mldsa44.json");
        address key = address(_sealedStore(f44));
        assertFalse(adapter.verify(key, f44.digest, f44.signature));
    }

    // ---------------------------------------------------------------- reverts

    function test_unsealedStore_reverts() public {
        MlDsaVerifierAdapter adapter = _deployAdapter(44);
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = _filledStore(f);
        vm.expectRevert(MlDsaKeyStore.NotSealed.selector);
        adapter.verify(address(s), f.digest, f.signature);
    }

    function test_notAStore_reverts() public {
        MlDsaVerifierAdapter adapter = _deployAdapter(44);
        Fx memory f = _fx("mldsa44.json");
        vm.expectRevert();
        adapter.verify(makeAddr("eoa"), f.digest, f.signature);
    }

    // ---------------------------------------------------------------- key store

    function test_store_readMatchesKey() public {
        Fx memory f = _fx("mldsa65.json");
        MlDsaKeyStore s = _sealedStore(f);
        assertTrue(s.isSealed());
        assertEq(s.keyHash(), f.expandedKeyHash);
        assertEq(s.chunkCount(), 4);
        assertEq(keccak256(s.read()), keccak256(f.expandedKey));
    }

    function test_store_events() public {
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = new MlDsaKeyStore(f.expandedKeyHash, uint32(f.expandedKey.length));
        vm.expectEmit(false, false, false, false, address(s));
        emit MlDsaKeyStore.ChunkAppended(0, address(0), 0);
        s.append(f.expandedKey);
        vm.expectEmit(address(s));
        emit MlDsaKeyStore.Sealed(f.expandedKeyHash, f.expandedKey.length);
        s.seal();
    }

    function test_store_sealWrongHash_reverts() public {
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = new MlDsaKeyStore(keccak256("not the key"), uint32(f.expandedKey.length));
        s.append(f.expandedKey);
        vm.expectRevert(MlDsaKeyStore.KeyMismatch.selector);
        s.seal();
    }

    function test_store_sealIncomplete_reverts() public {
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = new MlDsaKeyStore(f.expandedKeyHash, uint32(f.expandedKey.length));
        s.append(_slice(f.expandedKey, 0, CHUNK));
        vm.expectRevert(MlDsaKeyStore.KeyMismatch.selector);
        s.seal();
    }

    function test_store_appendTooLong_reverts() public {
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = new MlDsaKeyStore(f.expandedKeyHash, uint32(f.expandedKey.length));
        vm.expectRevert(MlDsaKeyStore.TooLong.selector);
        s.append(bytes.concat(f.expandedKey, hex"00"));
    }

    function test_store_appendAfterSeal_reverts() public {
        MlDsaKeyStore s = _sealedStore(_fx("mldsa44.json"));
        vm.expectRevert(MlDsaKeyStore.AlreadySealed.selector);
        s.append(hex"01");
        vm.expectRevert(MlDsaKeyStore.AlreadySealed.selector);
        s.seal();
    }

    function test_store_nonDeployer_reverts() public {
        Fx memory f = _fx("mldsa44.json");
        MlDsaKeyStore s = new MlDsaKeyStore(f.expandedKeyHash, uint32(f.expandedKey.length));
        vm.startPrank(makeAddr("stranger"));
        vm.expectRevert(MlDsaKeyStore.NotDeployer.selector);
        s.append(hex"01");
        vm.expectRevert(MlDsaKeyStore.NotDeployer.selector);
        s.seal();
        vm.stopPrank();
    }

    function test_store_emptyChunk_reverts() public {
        MlDsaKeyStore s = new MlDsaKeyStore(bytes32(0), 1);
        vm.expectRevert(MlDsaKeyStore.EmptyChunk.selector);
        s.append("");
    }

    function test_store_readUnsealed_reverts() public {
        MlDsaKeyStore s = _filledStore(_fx("mldsa44.json"));
        vm.expectRevert(MlDsaKeyStore.NotSealed.selector);
        s.read();
    }
}
