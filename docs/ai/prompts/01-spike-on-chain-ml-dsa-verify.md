# Spike on-chain ML-DSA verify

Sent 2026-12-05T04:32:18.399Z to a Claude coding agent (model: Opus).

---

Feasibility spike for a hackathon project (deadline in ~36 h, so be fast: target 60–90 minutes of work, stop and report when the questions are answered).

## Goal
Decide whether a Solidity contract on **Hedera testnet** (EVM Prague, compile with `evm_version = "cancun"`, per-transaction gas cap 15,000,000, EIP-170 runtime size limit ~24 KB, EIP-3860 initcode limit 49,152 bytes) can verify a **standard FIPS 204 ML-DSA signature produced off-chain by the npm library `@noble/post-quantum` (v0.7.x)**. The use case: a vault contract checks the owner's post-quantum signature over a 32-byte digest before executing a large transfer. One verification per approval; the public key is fixed per vault.

## Where to work
Repo: `~/Work/project/web3/lattice` (fresh git repo, empty, branch `main`). Put everything under `spikes/pq-verify/` (a Foundry project plus a small Node script directory). Vendored third-party code goes under `spikes/pq-verify/lib/` via `forge install` (git submodule) or a plain clone with the upstream commit hash recorded in a README — do not copy-paste it into our own source files. Toolchain present: forge 1.10.0, node v26, pnpm 12.

Do NOT commit; leave the working tree for me to review and commit. Do NOT send any network transaction (no keys are available); everything is local `forge test` measurement. Do not read any `.env` file anywhere.

## Candidates
1. https://github.com/ZKNoxHQ/ETHDILITHIUM (MIT, unaudited). Reported: ~8.1M gas for the NIST-compliant ML-DSA-44 verifier, ~4.8M for the "ETH" variant (which, I believe, swaps SHAKE for Keccak and is therefore NOT FIPS 204 — confirm). An "optimized" branch reportedly gets ~1.2M (NIST) — find out whether that branch exists, what it is called, and whether it works.
2. Fallback: https://github.com/ZKNoxHQ/ETHFALCON (MIT) — Falcon-512; `@noble/post-quantum` 0.7 also ships Falcon. Only measure this if ML-DSA fails a hard limit or you have time left.

## Questions to answer, with measured numbers
1. Which verifier contract(s) and entry function verify standard ML-DSA-44? Exact call shape: how is the public key supplied (raw bytes in calldata, pre-expanded and stored as contract code via SSTORE2-style "PKContract", etc.), and how must the signature be encoded (raw 2420 bytes vs. pre-decoded c/z/h)? Is there a helper to convert a raw FIPS 204 public key + signature into the form the contract wants, and can that conversion be done in TypeScript (write it if it's small), or does it need their Python tooling?
2. Runtime bytecode size of every contract that must be deployed (verifier, libraries, per-key contract) — each must be ≤ 24,576 bytes; initcode ≤ 49,152. Report sizes with `forge build --sizes`.
3. Gas: (a) deploy gas for each contract, (b) gas for one verify call measured in a forge test (report both the call gas and an estimate of total tx gas including calldata — note EIP-7623 calldata floor applies on Hedera). Must be under 15M with margin.
4. End-to-end proof: a Node/TypeScript script that generates an ML-DSA-44 keypair with `@noble/post-quantum`, signs a 32-byte message, and writes a JSON fixture; a forge test that loads the fixture and verifies it on the Solidity verifier — passing for the valid signature and failing for (i) a flipped message bit and (ii) a flipped signature byte. Pay attention to FIPS 204 details that commonly break interop: the context string / domain-separation prefix in the final standard (`M' = 0x00 || len(ctx) || ctx || M`), hedged vs deterministic signing (irrelevant to verification), and "pure" vs "external-mu"/prehash modes. If the Solidity verifier implements a pre-standard Dilithium round-3 or an internal-interface (`Verify_internal`) variant, say so and show which noble API (e.g. the internal sign function or passing a specific context) produces compatible signatures.
5. Does it also work for ML-DSA-65 (the level the project owner has prior experience with), or is only -44 supported?
6. If compiled with `evm_version = "cancun"` and the solc version the library requires, does everything build? Any use of opcodes or precompiles that might not exist on Hedera (list any precompile addresses the verifier calls; Hedera supports the standard Ethereum precompiles 0x01–0x0a and BLS 0x0b–0x11)?

## Report format (final message)
A short verdict first: GO (which variant, which branch/commit) or NO-GO with the fallback recommendation. Then a table: contract → runtime size, deploy gas; verify gas; a list of the exact files you created; the exact commands to reproduce; and every caveat or thing you could not verify. Mark each claim as measured, read-from-source, or assumed. Do not pad.
