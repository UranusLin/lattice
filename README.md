# Lattice

A DeFi treasury agent on Hedera whose authority is post-quantum.

- Live demo: https://lattice-two-peach.vercel.app
- Verify the agent yourself: https://lattice-two-peach.vercel.app/verify?name=treasurer.latticefleet.eth
- Agent name (ENSv2, Sepolia): `treasurer.latticefleet.eth`
- Vault (Hedera testnet): [`0x89d30ee03b05285c2a9784f320d10f68d37b0cb1`](https://hashscan.io/testnet/contract/0x89d30ee03b05285c2a9784f320d10f68d37b0cb1)

Built from scratch for ETHGlobal Agentic Markets (December 2026).

## What it does

An AI agent keeps a vault balanced between HBAR and USDC on SaucerSwap. It reads the Chainlink HBAR/USD feed, decides, and acts.

- Small trades run at once, on a short-lived ECDSA key, inside limits the vault contract enforces.
- Larger trades are only proposed. They run after the owner approves with two keys: a wallet transaction (ECDSA) that carries an ML-DSA-65 signature. The vault verifies that signature on-chain.
- Every decision is signed by the agent with ML-DSA-65 and written to the Hedera Consensus Service before the agent acts.
- The agent's ENS name publishes its ML-DSA public key, its log, its vault, its registry entry, its accounts and how it wants to be paid. Anyone can resolve the name and check the whole log in their browser.

Why: agent names, reputations and treasuries are long-lived, and Hedera's own roadmap puts post-quantum user keys in 2027. A contract can require a post-quantum signature today.

## What is post-quantum here, and what is not

| Part                                                           | Signature                                              | Checked by                                            |
| -------------------------------------------------------------- | ------------------------------------------------------ | ----------------------------------------------------- |
| Owner approvals, policy changes, withdrawals, allowing a token | ML-DSA-65 (FIPS 204), together with the owner's wallet | The vault contract, on Hedera                         |
| The agent's decision records                                   | ML-DSA-65                                              | Your browser, against the key on the agent's ENS name |
| The agent's own trades inside its limits                       | ECDSA session key, expires, capped by the vault        | The vault contract                                    |
| Hedera and Ethereum transactions themselves                    | ECDSA                                                  | The networks                                          |

So a forged ECDSA signature for the owner cannot move funds out of the agent's limits or change the rules, and cannot forge the agent's log. It could still pause the vault, reject proposals or remove a token from the allowlist: actions that only narrow what can happen. The agent's own ECDSA key stays a classical key; its damage is bounded by the vault's caps and its expiry. The networks themselves are not post-quantum, and this project does not claim to change that.

One ML-DSA-65 verification costs about 1.4M gas on Hedera (about 3 HBAR at today's testnet gas price). An approval costs about 1.65M gas in total.

## How the agent decides

The model gets numbers, not prose from the internet: the last 12 Chainlink rounds (price, realised volatility, trend), the vault's holdings valued at the pool price, the limits and what is left of them today, and its own last decisions. It follows a written mandate ([`web/src/agent/mandate.ts`](web/src/agent/mandate.ts)):

1. Keep the HBAR share of the vault's value inside a band centred on 50%.
2. The band is ±20 points in calm markets, ±15 in normal ones and ±10 in volatile ones, so exposure stays closer to neutral when the market moves fast.
3. A clear trend (more than 3% over the window) tilts the centre by 5 points.
4. Inside the band, hold. Outside, trade toward the centre, never more than the suggestion.
5. Prefer a trade that fits the limits. If the deviation is severe, ask for more and let the owner decide.

The model returns a structured decision with a short rationale. Code validates it, gets a quote, and routes it: within every limit → `rebalance`; over a limit → `propose`; within limits but in the cooldown → deferred. The model cannot do anything the contract does not allow.

On testnet the SaucerSwap pool price has nothing to do with the oracle price (the pool says about 1.95 USDC per HBAR; Chainlink says about $0.045). The agent uses the oracle only as a signal and the pool only for valuation and execution.

One tick, in order:

1. Read the market and the vault.
2. Ask the model; validate; route.
3. Sign a `decision` record and submit it to HCS. If this fails, stop.
4. Send the vault transaction with the record's hash. The vault emits that hash in its event.
5. Sign and submit an `outcome` record with the transaction hash and status.

Records are chained: each one carries the hash of the previous one, so a missing record is visible.

## The vault

[`contracts/src/Vault.sol`](contracts/src/Vault.sol). No proxy, no factory.

What the agent key can do:

- `rebalance`: swap HBAR for an allowed token or back, through the SaucerSwap V2 router only, with the vault as recipient. Limits: HBAR value per trade and per day, a cooldown, and for token sales also a per-trade and per-day cap in token units. The pool fee is fixed by the owner per token.
- `propose`: store a trade for the owner. Proposals expire after one hour.

What the owner can do with the wallet alone: `pause`, `reject`, `disallowToken`. These only narrow what can happen.

What needs the wallet and an ML-DSA signature: `approve`, `setPolicy`, `setAgent`, `allowToken` / `associate`, `withdraw`, `unpause`. Each signature covers the action, the chain id, the vault address and a nonce.

The ML-DSA verifier is [ZKNOX ETHDILITHIUM](https://github.com/ZKNoxHQ/ETHDILITHIUM), vendored unchanged. Signatures come from [`@noble/post-quantum`](https://github.com/paulmillr/noble-post-quantum) and are standard FIPS 204 signatures; nothing is pre-processed off-chain except expanding the public key once at setup. Details and gas numbers are in [`contracts/README.md`](contracts/README.md).

## ENS

ENSv2 on Sepolia. `latticefleet.eth` is the fleet; each agent is a subname with its own resolver, because ENSv2 resolver roles are per resolver.

Records on `treasurer.latticefleet.eth`:

| Record                                    | Standard          | Value                                                    |
| ----------------------------------------- | ----------------- | -------------------------------------------------------- |
| `addr` (60) and `addr` for Hedera testnet | ENSIP-9, ENSIP-11 | the agent's address                                      |
| `agent-context`, `agent-endpoint[web]`    | ENSIP-26          | what the agent does, where to reach it                   |
| `agent-registration[<registry>][318]`     | ENSIP-25          | link to the agent's ERC-8004 entry on Hedera testnet     |
| `accounts[296]` and the signed consent    | ENSIP-28          | the account the agent operates, with its EIP-712 consent |
| `payment-preference`                      | ENSIP-31          | HBAR and USDC on Hedera testnet                          |
| `pq-key[ml-dsa-65]`                       | project-defined   | the agent's 1952-byte ML-DSA public key                  |
| `agent-log`                               | project-defined   | `hedera:testnet:0.0.11740840`                            |
| `agent-vault`                             | project-defined   | `eip155:296:0x89d3…0cb1`                                 |

Enhanced Access Control: the agent's own address may edit `agent-context` and `agent-endpoint[web]` and nothing else. It [did update its own context](https://sepolia.etherscan.io/tx/0xde7ba1808fbb4b97024694c6078db7b24e1293e51e8f14e00edb3e7f9e2665eb); an attempt to overwrite its key is refused by the resolver with `EACUnauthorizedAccountRoles` (`pnpm tsx scripts/ens-agent-write.ts --try-overwrite-key` shows it).

The site is configured with one value, the ENS name. The key, the log topic and the vault address are resolved from it at run time. The verify page takes any name.

What `/verify` checks, all in the browser:

1. The name resolves on Sepolia.
2. It publishes an ML-DSA key.
3. The topic named by `agent-log` exists and has records.
4. Every record's signature is valid under that key, and the hash chain is intact from the first record.
5. Every executed or proposed action matches an event emitted by the vault named in `agent-vault`: same record hash, same tokens, same amount, sent by the agent's address.

It also checks the ENSIP-25 link in both directions (the name's record, and that the registry's registration file names this ENS name) and the ENSIP-28 consent signature. An empty log is never shown as verified.

## Deployed

Hedera testnet (chain 296):

| What               | Address or id                                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Vault              | [`0x89d30ee03b05285c2a9784f320d10f68d37b0cb1`](https://hashscan.io/testnet/contract/0x89d30ee03b05285c2a9784f320d10f68d37b0cb1)              |
| ML-DSA-65 verifier | [`0x2fe1f9b6385e0863cbd8ef33043ae2a72098407a`](https://hashscan.io/testnet/contract/0x2fe1f9b6385e0863cbd8ef33043ae2a72098407a)              |
| Verifier adapter   | [`0x29cb03e93c53a81e26fe43ecd367a7b5f64b18c7`](https://hashscan.io/testnet/contract/0x29cb03e93c53a81e26fe43ecd367a7b5f64b18c7)              |
| Owner key store    | [`0x99ccef6f295f663a0ea0e80810febc150ab5ef85`](https://hashscan.io/testnet/contract/0x99ccef6f295f663a0ea0e80810febc150ab5ef85)              |
| Decision log (HCS) | [`0.0.11740840`](https://hashscan.io/testnet/topic/0.0.11740840)                                                                             |
| Agent account      | [`0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac`](https://hashscan.io/testnet/account/0x6ad1b951Bd2Eb04c6515ccDDBba08542806751Ac)               |
| ERC-8004 identity  | agent 318 in [`0x8004A818BFB912233c491871b3d84c89A494BD9e`](https://hashscan.io/testnet/contract/0x8004A818BFB912233c491871b3d84c89A494BD9e) |

Transactions worth opening:

- A trade the agent decided and executed on its own: [`0x559c3935…`](https://hashscan.io/testnet/transaction/0x559c393522011f7a1f084b37c78c9244e2a61d300b122453bda74853ca7cc0f0)
- A proposal approved with an ML-DSA-65 signature: [`0x5489c5d9…`](https://hashscan.io/testnet/transaction/0x5489c5d9f0a43ad7e3be531fead1ff96e1bdf64b56b859e41ba469385abd772f)
- A trade over the HBAR limit, refused by the vault: [`0x3a2029fe…`](https://hashscan.io/testnet/transaction/0x3a2029fef8b30f09533bdbba119cb4f47d1c1b9cc84823316642628d8f9c9640)
- A token sale over its cap, refused by the vault: [`0xa71e60da…`](https://hashscan.io/testnet/transaction/0xa71e60dafb0dbb479d0e365316627d41b001f5104fb3fa1666b5e3457f7ef4a7)
- A withdrawal signed with ML-DSA-65: [`0x9741ca57…`](https://hashscan.io/testnet/transaction/0x9741ca5773ef2e3cef6770d4f7e51e10e6a7179cf90942268c024e80d2f59fa6)

All addresses and transaction hashes are in [`web/deployments/`](web/deployments/). The first vault (`0x5a3b…4f91`) is paused and empty: a review found that token sales were limited only by the HBAR they returned, so the vault was fixed, redeployed, and the funds were moved with ML-DSA-signed withdrawals. Its log is HCS topic `0.0.11740091`.

Sepolia: `latticefleet.eth` and `treasurer.latticefleet.eth` in the ENSv2 registry, resolver [`0x9944A0cA5cB8cC46a99565C2895be9400a86714B`](https://sepolia.etherscan.io/address/0x9944A0cA5cB8cC46a99565C2895be9400a86714B).

## Architecture

```
Owner: browser wallet (ECDSA) + ML-DSA key, encrypted in the browser
   |  approve / set policy / withdraw: wallet tx carrying an ML-DSA signature
   v
Vault (Solidity, Hedera) ---- swaps ----> SaucerSwap V2 router
   ^            \
   | rebalance   '-- verify --> adapter --> ML-DSA-65 verifier, owner key store
   | propose
Agent host (holds the agent's keys)
   |- reads Chainlink HBAR/USD, the vault, a pool quote
   |- asks Claude for a decision, validates and routes it
   |- signs the record with ML-DSA-65 and submits it to HCS
   '- sends the vault transaction with the record hash

Site (no keys): dashboard and /verify
   reads ENS (Sepolia), the HCS mirror node and Hedera, verifies in the browser

ENS: treasurer.latticefleet.eth -> key, log, vault, registry entry, accounts, payment preference
```

There is no database. State is the vault, the HCS topic and ENS.

```
contracts/   Vault, ML-DSA key store and adapter, tests (Foundry)
web/         Next.js app: site, agent, scripts for deployment, ENS and smoke runs
spikes/      the measurement that decided on-chain verification was feasible
docs/        spec, plan, prompts
```

## Run it

Contracts:

```bash
git clone --recurse-submodules https://github.com/UranusLin/lattice
cd lattice/contracts
forge test
```

Web (Node 22 or newer, pnpm):

```bash
cd web
pnpm install
pnpm check        # format, lint, types, tests
pnpm dev          # reads the public values in .env.production / .env.local
```

The site needs no secrets. To run your own agent and vault, copy `web/.env.example` to `web/.env`, fill in a Hedera testnet ECDSA key and an Anthropic key, then follow the order in [`web/README.md`](web/README.md): `owner:keygen`, `deploy:pq`, `deploy:keystore`, `agent:keys`, `agent:topic`, `deploy:vault`, `smoke:vault`, and the `ens-*` scripts.

## Limits and honest notes

- Testnet only. The agent trades test funds on a pool whose price is not a market price, so nothing here says the strategy makes money.
- The vault cannot check slippage against an oracle on testnet, because the pool and the oracle disagree by design. It requires `minOut > 0` and delivery of at least `minOut`; the agent sets `minOut` from the pool quote.
- The owner's ML-DSA key lives in the browser, encrypted with a passphrase. That is demo-grade custody.
- The ML-DSA verifier is unaudited research code. So is this project.
- The agent's hot key is ECDSA. Its damage is bounded by the vault's caps and its expiry, not by cryptography.
- The dashboard checks the latest 40 records; `/verify` checks the whole log.
- One agent, one strategy. The ENS layout (a fleet name with one resolver per agent) is ready for more.

## Third-party code

- [ZKNOX ETHDILITHIUM](https://github.com/ZKNoxHQ/ETHDILITHIUM), branch `mldsa87`, commit `d46aa70`, MIT: git submodule at `contracts/lib/ETHDILITHIUM`. Unmodified.
- [forge-std](https://github.com/foundry-rs/forge-std) 1.17.0, commit `15b2df9`, MIT / Apache-2.0: vendored at `contracts/lib/forge-std`.
- npm dependencies are listed in `web/package.json`; the main ones are `@noble/post-quantum`, `viem`, `@hiero-ledger/sdk`, `@anthropic-ai/sdk` and Next.js.

No template or starter kit was used.

## AI usage

This project was built with Claude Code (Anthropic). I set the direction and the constraints, made the decisions, and reviewed the results; Claude wrote most of the code and documents.

- The design was worked out in a conversation and written down first: [`docs/specs/`](docs/specs/).
- The code was written from a plan: [`docs/plans/`](docs/plans/).
- Each coding or review agent got a written prompt. All of them are in [`docs/ai/prompts/`](docs/ai/prompts/), including the independent review and the fixes it led to.
- At run time the agent uses the Claude API to decide. The vault contract bounds what any decision can do.
