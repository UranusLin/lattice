# Lattice contracts

Foundry project for the Lattice vault (spec: `../docs/specs/2026-12-05-lattice-design.md`, section 5.1).

## What the vault does

One `Vault` per owner, deployed directly on Hedera (no factory, no proxy). It holds HBAR and HTS tokens (as ERC-20
facades) and trades them through the SaucerSwap V2 SwapRouter. Every trade has HBAR on exactly one side.

- **Agent** (`rebalance`, `propose`): an address with an expiry. `rebalance` executes a trade within the policy:
  `maxPerTrade`, `dailyLimit` (bucket keyed by `block.timestamp / 1 days`) and `cooldown` between rebalances. Larger
  trades go through `propose`, which stores the trade for one hour.
- **Owner**: `approve` executes a pending proposal outside the limits. `approve`, `setPolicy`, `setAgent`, `withdraw`,
  `unpause`, `allowToken` and `associate` all need an extra post-quantum (ML-DSA) signature, checked through
  `IPqVerifier`. `reject`, `pause` and `disallowToken` do not need one, because they only narrow what can happen.
- **PQ digest**: `keccak256(abi.encode(TAG, block.chainid, address(vault), pqNonce, payloadHash))`. The nonce
  increments on every successful check. The `*Digest()` view helpers return the digest for the current nonce, so
  clients never re-implement the encoding.
- **Swaps**: HBAR→token uses `multicall{value: amountIn}([exactInput(recipient = vault), refundETH()])`. Token→HBAR
  uses `approve(router, amountIn)`, then `multicall([exactInput(recipient = router), unwrapWHBAR(minOut, vault)])`,
  then resets any leftover allowance to 0. The vault never calls WHBAR directly. Output is checked by the vault's own
  balance delta (`>= minOut`).
- **Tokens**: each token has an owner-set `TokenConfig { allowed, fee, maxInPerTrade, dailyInLimit }`.
  - `associate(token, cfg, pqSig)` calls the HTS system contract `0x167` (`associateToken`; result 22 or 194 is
    accepted) and then allows the token with `cfg`.
  - `allowToken(token, cfg, pqSig)` does the same without association, for plain ERC-20s.
  - Both share the digest `allowTokenDigest(token, fee, maxInPerTrade, dailyInLimit)` (tag `LATTICE_ALLOW_TOKEN`).
    `cfg.allowed` is ignored and set to true.
  - `disallowToken(token)` removes a token. Pending proposals for it can then no longer be approved.

## Unit rule

Inside the contract, every HBAR amount is **tinybars (8 decimals)**: `msg.value`, balances, `maxPerTrade` and
`dailyLimit`. Never use `1 ether`. JSON-RPC `value` is in weibars (18 decimals), so scripts must convert.

## Limits

What bounds an agent `rebalance` in each direction:

- **HBAR→token**: the HBAR value limits only. `amountIn` (tinybars) must be within `maxPerTrade`, and today's HBAR usage
  plus `amountIn` must be within `dailyLimit`.
- **Token→HBAR**: both of the following.
  - The token's own caps, in token units: `amountIn <= maxInPerTrade`, and today's token usage (`tokenUsedToday`) plus
    `amountIn` must be within `dailyInLimit`. These caps bound how much of the vault a compromised agent key can sell,
    even into a manipulated pool that pays almost nothing.
  - The HBAR value limits, charged with the HBAR actually received. This is pre-checked with `minOut` and re-checked on
    the balance delta after the swap.
- **Both directions**: the cooldown since the last successful rebalance, and the pinned pool. `trade.fee` must equal
  `tokenConfig[token].fee`, otherwise `WrongFee`. The agent cannot pick a different, thinner pool.

Owner approvals of proposals skip the HBAR limits, the token caps and the cooldown, and consume none of them. The pinned
fee, the allowlist, `minOut > 0`, the deadline and pause still apply.

Slippage: `maxSlippageBps` is stored for the agent and the dashboard but not enforced on-chain. The testnet pool price is
unrelated to the Chainlink price, so an oracle bound would block every trade. The agent computes `minOut` from the pool
quote, and the contract only requires `minOut > 0` and delivery of at least `minOut`.

## Errors

| Error | When |
| --- | --- |
| `NotOwner()` / `NotAgent()` | wrong caller |
| `AgentExpired()` | `block.timestamp >= agentExpiry` |
| `Paused()` | the vault is paused (blocks `rebalance`, `propose`, `approve`) |
| `Reentrancy()` | re-entry into a function that swaps or transfers |
| `UnsupportedPair()` | not exactly one HBAR side |
| `TokenNotAllowed(token)` | the non-HBAR token is not in the allowlist |
| `ZeroMinOut()` | `minOut == 0` |
| `OverTradeLimit(value, max)` | the trade's HBAR value is above `maxPerTrade` |
| `OverDailyLimit(wouldUse, limit)` | today's usage would exceed `dailyLimit` |
| `Cooldown(readyAt)` | the cooldown since the last rebalance has not elapsed |
| `DeadlinePassed()` | `block.timestamp > trade.deadline` |
| `InsufficientOutput()` | the vault received less than `minOut` |
| `OverTokenTradeLimit(token, amountIn, max)` | token sold above `maxInPerTrade` (token units) |
| `OverTokenDailyLimit(token, wouldUse, limit)` | today's token sales would exceed `dailyInLimit` |
| `WrongFee(given, expected)` | `trade.fee` is not the token's pinned pool fee |
| `ProposalNotPending(id)` | the proposal is unknown, already executed or rejected |
| `ProposalExpired(id)` | the proposal is past its one-hour expiry |
| `BadPqSignature()` | the PQ signature does not verify for the current digest |
| `AssociateFailed(code)` | the HTS association failed (`-1` if the system call reverted) |
| `TransferFailed()` | an HBAR send or token call failed or returned `false` |

## Events

`Executed(recordHash, proposalId, tokenIn, tokenOut, amountIn, amountOut, viaApproval)` (`proposalId` is 0 for a
rebalance), `Proposed(id, recordHash, trade, expiresAt)`, `Approved(id)`, `Rejected(id)`, `PolicySet(policy)`,
`AgentSet(agent, expiry)`, `Withdrawn(token, amount, to)`, `PauseSet(paused)`,
`TokenAllowed(token, fee, maxInPerTrade, dailyInLimit)`, `TokenDisallowed(token)`.

## Build and test

```sh
cd contracts
forge build --sizes
forge test -vv
forge fmt --check
```

The tests use mocks under `test/mocks/`:

- `MockRouter`: Uniswap-V3-style, with a configurable rate and modes for under-delivery, misdirection, re-entry and
  partial spend.
- `MockPqVerifier`: accepts only `sig == digest`, which proves digest binding.
- `MockERC20`.
- The `0x167` system contract is mocked with `vm.mockCall`.

## Third-party code

- `lib/forge-std`: forge-std v1.17.0, commit 15b2df92a05d4d2f76a06653872fefb287e0e01c, MIT/Apache-2.0.
- `lib/ETHDILITHIUM`: git submodule, https://github.com/ZKNoxHQ/ETHDILITHIUM, branch `mldsa87`, commit
  d46aa70004de4ef9cd39c37a14154189d258495a, MIT. **Unaudited and experimental** (upstream: "DO NOT USE IN
  PRODUCTION"). Its nested submodule `lib/InterfaceVerifier` (5ec0596c7fad2fcdde8bdb2dd50565858c84007c) is the only
  one the build needs: `git submodule update --init contracts/lib/ETHDILITHIUM` then
  `git -C contracts/lib/ETHDILITHIUM submodule update --init lib/InterfaceVerifier`.

## Post-quantum verification

The vault checks the owner's ML-DSA (FIPS 204) signature through `IPqVerifier`. The production implementation is
`src/pq/MlDsaVerifierAdapter.sol`, over a ZKNOX verifier from `lib/ETHDILITHIUM`:

- `ZKNOX_dilithium65` for ML-DSA-65 (default) or `ZKNOX_dilithium` for ML-DSA-44 (fallback). The level is fixed by
  the verifier address the adapter is constructed with; the adapter code is the same.
- The verifiers need the Keccak-f[1600] helper contract (raw runtime `lib/ETHDILITHIUM/test/f1600_170.hex`, 21,622
  bytes, code hash `0x4afb4435…817b`, checked by the verifier at construction and on every call). They call no
  precompile. They are built with upstream's settings through a second compiler profile (`via_ir`, 1,000,000 runs, see
  `foundry.toml`); everything else keeps the default profile. Both build with solc 0.8.28 and `evm_version = cancun`.
- Verified mode: pure ML-DSA, empty context (`M' = 0x00 || 0x00 || digest`), the default of
  `@noble/post-quantum` `sign(msg, secretKey)`. The signature is passed raw (2,420 / 3,309 bytes). A wrong-length or
  malformed signature gives `false`; any revert inside the verifier is caught and gives `false`. The adapter reverts
  only if `keyRef` is not a sealed key store.

### Key layout

The verifier does not take the raw 1,312 / 1,952-byte public key but an expanded form (21,216 bytes for ML-DSA-44,
38,112 for ML-DSA-65): the K×L polynomials of `A_hat = ExpandA(rho)` (row-major), then the K polynomials
`NTT(t1 · 2^13)`, each as a length word (32) and 32 big-endian words with coefficient `8m+f` in bits `[32f, 32f+32)`
of word `m`, then a length word (64) and `tr = SHAKE256(pk, 64)`. `web/src/lib/mldsa-expand.ts` builds it
(`expandPublicKey`, `expandedKeyHash`, `chunk`).

`src/pq/MlDsaKeyStore.sol` holds one expanded key: `new MlDsaKeyStore(keccak256(expanded), expanded.length)`, then
`append(chunk)` (≤ 12,000 bytes recommended, each chunk becomes the code of a data contract), then `seal()`, which
checks length and hash and locks the store. `read()` reverts until sealed. The vault's `ownerPqKey` is the store
address. (`isSealed()` instead of `sealed()`: `sealed` is a reserved word in Solidity.)

### Measured gas (forge, cancun)

| | ML-DSA-44 | ML-DSA-65 |
| --- | --- | --- |
| `MlDsaVerifierAdapter.verify` (call frame) | 1,047,549 | 1,305,479 |
| `Vault.approve` with the real verifier (call frame, mock swap included) | 1,460,450 | 1,726,218 |
| verifier deploy (tx) | 4,912,152 | 5,094,525 |
| Keccak helper deploy (tx, shared) | ~4.72M | ~4.72M |
| adapter deploy | 270,676 | 270,676 |
| key store deploy + appends (12,000 B chunks) + seal | 0.51M + 2.65M + 2.07M + 0.05M | 0.51M + 3 × 2.65M + 0.57M + 0.07M |

Runtime sizes: `ZKNOX_dilithium` 22,787 B, `ZKNOX_dilithium65` 23,642 B (limit 24,576).

### Fixtures

`test/fixtures/mldsa{44,65}[-other].json` are generated with `@noble/post-quantum` 0.7.1, deterministically (fixed
key seeds, `extraEntropy: false`):

```bash
cd script/gen-fixtures && pnpm install && node gen.ts
```

They hold the raw and expanded key, its keccak256, a signature over a fixed digest (`test/MlDsaAdapter.t.sol`) and
signatures over the `setAgent` and `approve(1)` digests of the vault that `test/VaultPq.t.sol` deploys at a fixed
address on chain id 31337. `gen.ts` mirrors that test's constants and the vault digest encoding; the test asserts the
digests match, so any drift fails loudly and is fixed by regenerating.
