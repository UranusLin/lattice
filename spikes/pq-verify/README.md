# Spike: FIPS 204 ML-DSA verification in Solidity (Hedera target)

Question: can a contract on Hedera (cancun/Prague EVM, 15M gas/tx, EIP-170/3860)
verify a standard ML-DSA signature produced by `@noble/post-quantum` 0.7.x?

**Answer: yes.** ZKNOX ETHDILITHIUM, branch `mldsa87` @ `d46aa70`, ML-DSA-44 and -65.

## Vendored code (`lib/` is gitignored; `./setup.sh` recreates it at the pinned commits)

| dir | upstream | commit |
|-|-|-|
| `lib/ETHDILITHIUM` | https://github.com/ZKNoxHQ/ETHDILITHIUM (MIT, unaudited) | `d46aa70004de4ef9cd39c37a14154189d258495a` (branch `mldsa87`) |
| `lib/ETHDILITHIUM/lib/InterfaceVerifier` | ZKNOXHQ/InterfaceVerifier (submodule) | `5ec0596c7fad2fcdde8bdb2dd50565858c84007c` |
| `lib/ETHDILITHIUM/lib/sstore2` | 0xsequence/sstore2 (submodule) | `0a28fe61b6e81de9a05b462a24b9f4ba8c70d5b7` |
| `lib/forge-std` | foundry-rs/forge-std | v1.17.0 = `f3dae6e6ee381f25eb6a246f7da9b85c91a68219` |

The Keccak-f[1600] helper is raw runtime bytecode from
`lib/ETHDILITHIUM/test/f1600_170.hex` (21,622 B, codehash `0x4afb4435…817b`,
originally fireblocks-labs/evm-ml-dsa-verifier @ cca262b). Verifiers check the
codehash in the constructor and on every call.

## Reproduce

```bash
./setup.sh                                   # clones lib/, installs fixtures-gen deps
(cd fixtures-gen && node gen-fixtures.ts)    # writes fixtures/mldsa44.json, mldsa65.json
forge build --sizes
forge test -vv                               # interop + gas logs
forge test --match-test test_gas --gas-report
```

## Files

- `foundry.toml` – solc 0.8.30, via-IR, optimizer_runs 1e6 (upstream settings), `evm_version = "cancun"`.
- `fixtures-gen/expand-key.ts` – raw FIPS 204 pk (1312/1952 B) → expanded key (21,216/38,112 B) the verifier takes.
- `fixtures-gen/gen-fixtures.ts` – noble keygen (fixed seed), hedged sign of a 32-byte digest (empty ctx + a ctx variant), noble self-verify, writes JSON.
- `fixtures/*.json` – generated fixtures.
- `src/PQKeyVaultProbe.sol` – spike-only: key stored once via SSTORE2 chunks, tx carries only digest + sig.
- `test/MLDSAInterop.t.sol` – interop (valid / flipped msg bit / flipped byte in c~, z, h / ctx mismatch) and gas logs.
