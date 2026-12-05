// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

/// @notice Holds one expanded ML-DSA public key (the form the ZKNOX verifiers take, 21,216 bytes for ML-DSA-44 and
/// 38,112 bytes for ML-DSA-65). The key is written in chunks, each stored as the code of a data contract (runtime =
/// 0x00 || chunk, so the data contract cannot be called), then sealed against a hash and length fixed at
/// construction. After `seal` nothing can change.
contract MlDsaKeyStore {
    address public immutable deployer;
    bytes32 public immutable keyHash;
    uint32 public immutable keyLength;

    address[] internal _chunks;
    uint32 public length;
    bool public isSealed;

    event ChunkAppended(uint256 indexed index, address pointer, uint256 size);
    event Sealed(bytes32 keyHash, uint256 length);

    error NotDeployer();
    error AlreadySealed();
    error NotSealed();
    error EmptyChunk();
    error TooLong();
    error ChunkWriteFailed();
    error KeyMismatch();

    constructor(bytes32 expectedHash, uint32 expectedLength) {
        deployer = msg.sender;
        keyHash = expectedHash;
        keyLength = expectedLength;
    }

    /// @notice Stores the next chunk of the key. Keep chunks at or below ~12 KB so no data contract nears 24 KB.
    function append(bytes calldata chunk) external {
        if (msg.sender != deployer) revert NotDeployer();
        if (isSealed) revert AlreadySealed();
        if (chunk.length == 0) revert EmptyChunk();
        if (uint256(length) + chunk.length > keyLength) revert TooLong();

        // initcode: PUSH2 n, DUP1, PUSH2 0x000b, PUSH0, CODECOPY, PUSH0, RETURN, then the runtime (n = 1 + chunk)
        bytes memory initCode =
            abi.encodePacked(hex"61", uint16(chunk.length + 1), hex"8061000b5f395ff3", hex"00", chunk);
        address pointer;
        assembly ("memory-safe") {
            pointer := create(0, add(initCode, 32), mload(initCode))
        }
        if (pointer == address(0)) revert ChunkWriteFailed();

        emit ChunkAppended(_chunks.length, pointer, chunk.length);
        _chunks.push(pointer);
        length += uint32(chunk.length);
    }

    /// @notice Locks the key if the stored bytes are exactly the expected key.
    function seal() external {
        if (msg.sender != deployer) revert NotDeployer();
        if (isSealed) revert AlreadySealed();
        if (length != keyLength || keccak256(_read()) != keyHash) revert KeyMismatch();
        isSealed = true;
        emit Sealed(keyHash, length);
    }

    /// @notice The sealed key.
    function read() external view returns (bytes memory) {
        if (!isSealed) revert NotSealed();
        return _read();
    }

    function chunkCount() external view returns (uint256) {
        return _chunks.length;
    }

    function chunkAt(uint256 i) external view returns (address) {
        return _chunks[i];
    }

    function _read() internal view returns (bytes memory key) {
        key = new bytes(length);
        uint256 dst;
        assembly ("memory-safe") {
            dst := add(key, 32)
        }
        uint256 n = _chunks.length;
        for (uint256 i = 0; i < n; i++) {
            address p = _chunks[i];
            uint256 size = p.code.length - 1;
            assembly ("memory-safe") {
                extcodecopy(p, dst, 1, size)
            }
            dst += size;
        }
    }
}
