# Lattice: design

Date: 2026-12-05. Event: ETHGlobal Agentic Markets, Start from Scratch track. Submission deadline: 2026-12-07 01:00 Asia/Taipei. Prizes targeted: Hedera "Smartest DeFi Agent" and ENS "Best Integration of AI Agents with ENSv2".

## 1. Intent

Show a DeFi agent that makes its own decisions on Hedera while the authority over the money, and the record of what the agent decided, do not depend on elliptic-curve signatures.

Why: agent names, reputations and treasuries are long-lived. Hedera's own roadmap puts post-quantum user keys in 2027. A contract can enforce a post-quantum signature today, without waiting for the network.

## 2. Goals, non-goals, anti-goals

Goals

1. An AI agent decides on and executes swaps on SaucerSwap V2 (Hedera testnet) from a vault contract, reacting to the Chainlink HBAR/USD feed.
2. On-chain guardrails: per-trade and daily limits for the agent; anything larger needs the owner's approval.
3. The owner's approval is hybrid: a transaction from the owner's wallet (ECDSA) that carries an ML-DSA signature the vault verifies on-chain (subject to the spike in section 9).
4. Every decision is an ML-DSA-signed record on an HCS topic, cross-referenced with the vault transaction by a hash.
5. The agent has an ENSv2 name on Sepolia that publishes how to reach it, its registry entry, its accounts, its payment preferences and its post-quantum public key. A public page takes any ENS name, resolves those records and verifies the agent's log against the key.
6. A working live demo on a public URL.

Non-goals: mainnet, real funds, the "Most Profitable Agent" track, ParticleCS, Tachi, Uniswap, x402 payments, a database, mobile layouts beyond "does not break".

Anti-goals

- PQC as decoration. Every post-quantum signature in the project must be checked by something a user can see (the vault, or the verify page).
- Claims that overreach. Hedera transactions are still signed with ECDSA or Ed25519. The project protects the vault's authority and the decision log, not the network. The README says so.
- Anything hard-coded in the demo path (ENS requires this): names, keys and topics are resolved at run time.
- Reuse of earlier work. No code, design or asset from any previous project.

## 3. Approaches considered

A. Vault with post-quantum approval + signed HCS log + ENS as key directory (chosen). Hits the Hedera extras (live data, guardrails with human approval, HCS audit trail, ERC-8004 identity) and gives ENS a job nothing else does: the name is the trust root for the agent's signatures.

B. Identity only: PQ-signed log and ENS records, one plain swap from an EOA, no vault. About half the work. Rejected as the primary plan because it gives up the guardrail points on the Hedera track; kept as the fallback shape if the vault slips.

C. Full PQ smart account (every action PQ-signed, relayed). Rejected: one verification costs millions of gas, so putting it on the agent's hot path makes every small trade cost dollars and adds a relayer.

## 4. System overview

```
Owner: browser wallet (ECDSA, chain 296) + ML-DSA key held in the browser
   |  approve / reject / set policy  (wallet tx carrying an ML-DSA signature)
   v
Vault (Solidity, Hedera testnet) --exactInput--> SaucerSwap V2 SwapRouter
   ^            \
   | rebalance   \-- verify --> ML-DSA verifier (vendored, per-key contract)
   | propose
Agent (TypeScript, runs as a server route on a schedule and on demand)
   |- reads Chainlink HBAR/USD rounds, vault balances, SaucerSwap quote
   |- asks Claude for a decision, validates it against the policy
   |- signs the decision record with ML-DSA, submits it to an HCS topic
   '- sends the vault transaction with the record hash

ENS (Sepolia, ENSv2): <agent>.<fleet>.eth
   records: addresses, agent-context, agent-endpoint[...], agent-registration[...],
            accounts[296] + consent, payment-preference, pq public key, log topic

Web (Next.js): dashboard for the owner, public verify page for anyone
```

No database. State is read from the vault, the HCS topic (mirror node) and ENS.

## 5. Components

### 5.1 Vault contract

One vault per owner, deployed directly (no factory). Holds HBAR and HTS tokens as ERC-20 facades.

State: `owner` (address), `ownerPqKey` (reference to the verifier's key contract), `agent` (address) with `agentExpiry`, `router`, `whbar`, allowed tokens (set), `Policy { maxPerTrade, dailyLimit, maxSlippageBps, cooldown }`, daily usage bucket keyed by `block.timestamp / 1 days`, proposals, `pqNonce`.

Units: HBAR amounts are tinybars (8 decimals) everywhere inside the contract; the limits are expressed in tinybars of HBAR value, and a trade that sells a token is measured by the HBAR it receives (`minOut`) or pays.

Agent functions (`msg.sender == agent`, not expired, not paused):

- `rebalance(Trade t, bytes32 recordHash)`: requires the trade within `maxPerTrade`, the day's total within `dailyLimit`, `cooldown` elapsed, both tokens allowed, `t.minOut > 0`. Executes the swap through the router with the vault as recipient. Emits `Executed(recordHash, …)`. Otherwise reverts with a named error (`OverTradeLimit`, `OverDailyLimit`, `TokenNotAllowed`, `Cooldown`, `AgentExpired`).
- `propose(Trade t, bytes32 recordHash) returns (uint256 id)`: stores a proposal with an expiry (1 hour). Emits `Proposed`.

`Trade { address tokenIn; address tokenOut; uint24 fee; uint256 amountIn; uint256 minOut; uint64 deadline; }`. `address(0)` means HBAR; the vault substitutes WHBAR in the path, sends value for HBAR-in and unwraps through the router's multicall for HBAR-out, as SaucerSwap documents. The vault never calls the WHBAR contract directly.

Owner functions (`msg.sender == owner`):

- `approve(uint256 id, bytes pqSig)`: verifies the ML-DSA signature over `digest = keccak256(abi.encode("LATTICE_APPROVE", block.chainid, address(this), pqNonce, id, keccak256(abi.encode(trade))))`, increments `pqNonce`, executes the trade (limits do not apply; slippage and token allowlist still do). Emits `Approved` and `Executed`.
- `reject(uint256 id)`: no PQ signature needed (rejecting moves no money).
- `setPolicy(Policy, bytes pqSig)`, `setAgent(address, uint64 expiry, bytes pqSig)`, `withdraw(address token, uint256 amount, address to, bytes pqSig)`: each verifies a PQ signature over a typed digest with `pqNonce`.
- `pause()` / `unpause(bytes pqSig)`: pausing is cheap and immediate; unpausing needs the PQ signature.
- `associate(address token)`: associates the vault with an HTS token through the HTS system contract `0x167` and adds it to the allowlist.

The hybrid rule is: money leaves the agent's limits only when both the owner's wallet and the owner's ML-DSA key agree.

Verifier interface the vault depends on: `IPqVerifier.verify(address keyRef, bytes32 digest, bytes sig) view returns (bool)`. A thin adapter wraps the vendored verifier so the vault does not know which scheme is behind it.

### 5.2 Agent

TypeScript, one module per concern: `feeds` (Chainlink rounds, SaucerSwap quoter, vault state), `decide` (prompt + schema + validation), `record` (canonical JSON, hash, ML-DSA sign), `hcs` (submit, read), `act` (vault transactions). Runs inside the web app as a server route: on a schedule and from a rate-limited "run now" button.

One tick:

1. Read: last N Chainlink rounds (price, realised volatility, trend), vault balances, policy and today's usage, a quote for the candidate trade, the last few records from HCS.
2. Decide: Claude returns `{ action: "hold" | "rebalance", sell, buy, amountIn, rationale, confidence }` as structured output. The model picks direction and size; the code clamps nothing silently: a decision outside the allowlist or with a malformed amount is rejected and recorded as `invalid`.
3. Route: within limits → `rebalance`; above `maxPerTrade` or the remaining daily allowance → `propose`.
4. Record (before acting): a `decision` record signed with the agent's ML-DSA key goes to HCS; its hash is the `recordHash` passed to the vault.
5. Act, then write an `outcome` record with the transaction hash and status.

Testnet prices: the SaucerSwap testnet pool price is unrelated to the oracle price. The agent uses the oracle only as the signal (volatility, direction) and the pool only for execution and valuation. The README states this.

Record format (canonical JSON, keys sorted, no whitespace):

```
{ "v":1, "kind":"decision"|"outcome", "agent":"<ens name>", "seq":n, "ts":unix,
  "prev":"0x<hash of previous record>", "inputs":{…summary…}, "decision":{…},
  "tx":"0x…"? , "status":"…"? }
```

Envelope on HCS: `{ "r": <record>, "alg":"ML-DSA-65", "sig":"<base64>" }`. `recordHash = keccak256(utf8(canonical(record)))`. `prev` chains the records so a missing one is detectable.

Keys the agent holds: an ECDSA key (its Hedera account: pays gas, is the vault's `agent`, is the HCS submit key) and an ML-DSA secret key (signs records). Both are server environment secrets.

### 5.3 ENS (Sepolia, ENSv2)

- One parent name `<fleet>.eth`, registered through the ENSv2 ETHRegistrar with MockUSDC.
- A UserRegistry as the parent's subregistry. Each agent is a subname `<agent>.<fleet>.eth` with its own PermissionedResolver instance, because resolver roles are per instance.
- Records on the agent name:
  - `addr` (coin type 60) and `addr` for Hedera testnet (coin type `0x80000128`): the agent's EVM address.
  - text `agent-context`, `agent-endpoint[web]` (ENSIP-26). `agent-endpoint[mcp]` only if an MCP endpoint is actually served.
  - text `agent-registration[<ERC-7930 of the Hedera testnet ERC-8004 registry>][<agentId>]` = `"1"` (ENSIP-25), after registering the agent in the ERC-8004 IdentityRegistry on Hedera testnet with the ENS name in its registration file.
  - data `accounts[296]` and `accounts[296][<agent address>]` with the agent's EIP-712 consent (ENSIP-28).
  - data `payment-preference` (ENSIP-31): HBAR and USDC on Hedera testnet.
  - data `pq-key[ml-dsa-65]`: the agent's raw ML-DSA public key. text `agent-log`: `hedera:testnet:<topic id>`.
- Enhanced Access Control: the agent's address is granted setter roles for `agent-context` and `agent-endpoint[web]` only. The owner keeps `pq-key[...]`, `agent-registration[...]` and the address records. The demo shows the agent updating its own context and failing to overwrite its key.

`pq-key[...]` and `agent-log` are not ENSIPs. They are project-defined keys and are labelled as such.

### 5.4 Web

- `/` dashboard: vault balances and policy, today's usage, decision feed (each row: rationale, record signature status, HashScan links), pending proposals with Approve / Reject, "run now".
- Owner key management: generate an ML-DSA key in the browser, store it encrypted with a passphrase in IndexedDB, export/import. Demo-grade custody, stated as such.
- `/verify`: input any ENS name → resolve the records live → show the agent profile → fetch its HCS topic from the mirror node → verify every record's ML-DSA signature and the `prev` chain in the browser → for each `outcome`, check the vault event carries the same `recordHash`.

Design direction is set when the web work starts; it must not resemble any earlier project.

## 6. Error handling

- Agent tick failures are records too (`kind: "outcome"`, `status: "failed"`, reason). A tick never retries a vault transaction without reading the vault state first.
- HCS submit fails → the tick stops before acting; nothing is executed without a record.
- Verify page: a missing record, a bad signature or a broken `prev` link is shown on the row, not hidden.
- Contract: named custom errors for every refusal; the dashboard maps them to plain sentences.

## 7. Testing

- Forge unit tests for the vault with a mock router and a mock verifier: every limit, every revert, proposal lifecycle, PQ nonce replay, pause.
- Forge test with the real verifier and a fixture signed by `@noble/post-quantum`.
- Vitest for canonical JSON and hashing, record sign/verify, ERC-7930 and ENSIP-31 encoding, decision validation and routing.
- Scripted smoke run on Hedera testnet and Sepolia; transaction links go in the README.

## 8. Deliverables and rules

Public GitHub repo with small commits; README with setup, architecture, how the agent decides, addresses and links, limits, AI usage; committed specs, plans and prompts; live demo URL; 2–4 minute video recorded by the owner in their own voice.

## 9. Open item: on-chain ML-DSA verification (spike first)

Published figures for Solidity ML-DSA-44 verification are 4.8M–8.1M gas per call (ZKNOX ETHDILITHIUM, MIT, unaudited). Hedera's per-transaction cap is 15M. The first task is a spike that measures code size, deploy gas and verify gas, and proves a signature from `@noble/post-quantum` verifies. Outcomes:

1. Standard ML-DSA verifies within the limits → as designed.
2. Only Falcon fits → the owner key is Falcon-512 (FN-DSA); the rest is unchanged. Hedera's roadmap prefers FN-DSA, so this is still on topic.
3. Neither fits → `IPqVerifier` is not deployed; approvals are wallet transactions, the dashboard verifies the ML-DSA approval off-chain and records it on HCS, and the README says the on-chain check is missing.

The agent's record key is ML-DSA-65 in all three cases (verified in the browser, no gas constraint).

## 10. Stretch, in order

1. Second agent with a different strategy and its own budget from the same vault, as a sibling subname (fleet).
2. MCP endpoint that serves the agent's state and records, published in `agent-endpoint[mcp]`.
3. x402-paid data source.

## 11. Amendments after building (2026-12-05)

What changed from the text above, and why.

- Spike result (section 9): outcome 1. Standard ML-DSA-65 signatures from `@noble/post-quantum` verify on Hedera testnet at about 1.4M gas, so the owner key is ML-DSA-65, not a fallback.
- Token caps: an independent review found that a token sale was limited only by the HBAR it returned, so a stolen agent key could sell the whole token balance at a bad price. Each allowed token now has a per-trade and a daily cap in token units and a pool fee fixed by the owner. Allowing a token needs the ML-DSA signature. The vault was redeployed and the funds moved.
- Slippage: section 5.1 says slippage still applies on `approve`. On-chain, only `minOut > 0` and delivery of at least `minOut` are enforced, for every trade; `maxSlippageBps` is advisory and used by the agent when it sets `minOut`. Reason: the testnet pool price is unrelated to the oracle price.
- PQ digest: the implemented encoding is `keccak256(abi.encode(TAG, chainid, vault, pqNonce, payloadHash))` with `TAG = keccak256("LATTICE_<ACTION>")` and the action's arguments hashed into `payloadHash`. `Vault.sol` is the reference.
- Cooldown: a trade within the limits but inside the cooldown is deferred, not proposed.
- Records carry the vault (`inputs.vault`, CAIP-10) and the exact trade sent, so a verifier can compare them with the vault's event.
- ENS: one more project-defined text record, `agent-vault`. The site is configured with the ENS name only and resolves key, log and vault from it. The ENSIP-25 check is done in both directions.
- Hosting: the site (no keys) runs on Vercel; the agent (keys) runs on a separate host and the site forwards `/api/tick` to it.
- Not built: the stretch items in section 10.
