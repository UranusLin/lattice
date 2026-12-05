# Lattice contracts

Foundry project for the Lattice vault (spec: `../docs/specs/2026-12-05-lattice-design.md`, section 5.1).

## What the vault does

One `Vault` per owner, deployed directly on Hedera (no factory, no proxy). It holds HBAR and HTS tokens (as ERC-20
facades) and trades them through the SaucerSwap V2 SwapRouter. Every trade has HBAR on exactly one side.

- **Agent** (`rebalance`, `propose`): an address with an expiry. `rebalance` executes a trade within the policy:
  `maxPerTrade`, `dailyLimit` (bucket keyed by `block.timestamp / 1 days`) and `cooldown` between rebalances. Larger
  trades go through `propose`, which stores the trade for one hour.
- **Owner**: `approve` executes a pending proposal outside the limits. `approve`, `setPolicy`, `setAgent`, `withdraw` and
  `unpause` all need an extra post-quantum (ML-DSA) signature, checked through `IPqVerifier`. `reject` and `pause` do
  not need one, because they move no money.
- **PQ digest**: `keccak256(abi.encode(TAG, block.chainid, address(vault), pqNonce, payloadHash))`. The nonce
  increments on every successful check. The `*Digest()` view helpers return the digest for the current nonce, so
  clients never re-implement the encoding.
- **Swaps**: HBAR→token uses `multicall{value: amountIn}([exactInput(recipient = vault), refundETH()])`. Token→HBAR
  uses `approve(router, amountIn)`, then `multicall([exactInput(recipient = router), unwrapWHBAR(minOut, vault)])`,
  then resets any leftover allowance to 0. The vault never calls WHBAR directly. Output is checked by the vault's own
  balance delta (`>= minOut`).
- **HTS**: `associate(token)` calls the system contract `0x167` (`associateToken`; result 22 or 194 is accepted) and
  allowlists the token. `allowToken` allowlists a plain ERC-20.

## Unit rule

Inside the contract, every HBAR amount is **tinybars (8 decimals)**: `msg.value`, balances, `maxPerTrade` and
`dailyLimit`. Never use `1 ether`. JSON-RPC `value` is in weibars (18 decimals), so scripts must convert.

A trade's HBAR value for the limits is:

- HBAR→token: `amountIn`.
- Token→HBAR: the HBAR actually received. It is pre-checked with `minOut` and re-checked after the swap.

`maxSlippageBps` is advisory. On testnet there is no oracle, so on-chain the vault only enforces `minOut > 0`.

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
| `ProposalNotPending(id)` | the proposal is unknown, already executed or rejected |
| `ProposalExpired(id)` | the proposal is past its one-hour expiry |
| `BadPqSignature()` | the PQ signature does not verify for the current digest |
| `AssociateFailed(code)` | the HTS association failed (`-1` if the system call reverted) |
| `TransferFailed()` | an HBAR send or token call failed or returned `false` |

## Events

`Executed(recordHash, proposalId, tokenIn, tokenOut, amountIn, amountOut, viaApproval)` (`proposalId` is 0 for a
rebalance), `Proposed(id, recordHash, trade, expiresAt)`, `Approved(id)`, `Rejected(id)`, `PolicySet(policy)`,
`AgentSet(agent, expiry)`, `Withdrawn(token, amount, to)`, `PauseSet(paused)`, `TokenAllowed(token)`.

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
