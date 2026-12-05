# Lattice implementation plan

Spec: `docs/specs/2026-12-05-lattice-design.md`. Deadline 2026-12-07 01:00 Asia/Taipei; code freeze 2026-12-06 17:00, then video and submission.

## Layout

```
contracts/   Foundry project: Vault, IPqVerifier, adapters, tests, deploy scripts
web/         One Next.js app (App Router, TypeScript). Also holds the agent and the scripts:
  src/lib/       pure code shared by browser, server and scripts (records, encodings, PQ)
  src/agent/     feeds, decide, hcs, act, tick
  src/app/       dashboard, /verify, API routes
  scripts/       tsx scripts: ENS setup, ERC-8004 registration, HCS topic, smoke runs
spikes/      throwaway measurements kept for the record
docs/        specs, plans, prompts
```

## Global constraints

- Solidity 0.8.28, `evm_version = "cancun"`, optimizer on. Hedera testnet chain id 296, RPC `https://testnet.hashio.io/api`.
- Inside contracts HBAR is tinybars (8 decimals). Never use `1 ether`. JSON-RPC `value` is weibars (18 decimals): scripts convert.
- Node 22+, pnpm, TypeScript strict, vitest. `@noble/post-quantum` for ML-DSA, `viem` for EVM, `@hiero-ledger/sdk` for HCS.
- No secrets in the repo. `.env.example` lists names only.
- No code, design or asset from any earlier project. Third-party code only as declared dependencies or under `lib/` with licence and commit.
- Commits are small and frequent, messages in plain English, no tool attribution lines.

## Review focus

1. Units: a limit compared against the wrong decimal scale.
2. Replay: a PQ signature accepted twice or on another vault/chain.
3. A proposal executed after expiry, twice, or after rejection.
4. Records: two encoders producing different canonical bytes for the same record.
5. A swap whose output goes anywhere but the vault.

## Tasks

### T0 Spike: on-chain ML-DSA verify (spikes/pq-verify)
Measure size, deploy gas, verify gas; prove a noble-signed signature verifies. Decides spec section 9.

### T1 Vault contract (contracts/)
`src/Vault.sol`, `src/IPqVerifier.sol`, `src/interfaces/ISwapRouter.sol`, `test/Vault.t.sol`, mocks under `test/mocks/`.
Produces: the ABI in spec 5.1. MVP restriction: every trade has HBAR on exactly one side.
Tests: every limit and named revert, daily bucket rollover, cooldown, agent expiry, proposal lifecycle (approve, reject, expire, double-approve), PQ digest binding (chain id, vault, nonce, id, trade), nonce replay, pause/unpause, output recipient is the vault, HBAR-in sends value, token-in approves exactly `amountIn`.

### T2 Web scaffold and core library (web/src/lib)
Next.js app skeleton, vitest. `records.ts` (canonicalize, hash, sign, verify, chain check), `pq.ts` (ML-DSA key generation, sign, verify, base64), `erc7930.ts`, `ensip.ts` (ENSIP-25 key, ENSIP-28 consent typed data and record encoding, ENSIP-31 encoding, ENSIP-11 coin type).
Tests: spec vectors from ENSIP-25/31, round trips, tamper detection, canonical JSON stability.

### T3 Verifier adapter (contracts/) — after T0
Adapter implementing `IPqVerifier` over the vendored verifier; fixture test with a noble signature; TypeScript helper that turns a raw key/signature into the calldata the adapter needs.

### T4 Hedera deployment (contracts/script, web/scripts)
Deploy verifier, key contract, vault; associate tokens; fund; create the HCS topic; register the agent in ERC-8004. Smoke: one `rebalance`, one refused trade, one `propose` → `approve`.

### T5 Agent (web/src/agent)
`feeds.ts`, `decide.ts`, `hcs.ts`, `act.ts`, `tick.ts`; API route with schedule and rate-limited manual trigger. Tests for validation and routing with fake feeds and a fake model.

### T6 ENS setup (web/scripts/ens-*.ts)
Register parent, deploy UserRegistry, mint the agent subname with its own resolver, write all records, grant the agent its setter roles. Demonstrate the allowed and the refused write.

### T7 Web UI (web/src/app)
Dashboard, owner key management, approvals, `/verify`.

### T8 Ship
Deploy the web app, fill the README (addresses, links, limits), video outline for the owner.

Order: T0, T1, T2 in parallel → T3, T5, T6 → T4 (needs funded accounts) → T7 → T8.
