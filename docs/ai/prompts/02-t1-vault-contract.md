# T1 Vault contract

Sent 2026-12-05T04:35:09.845Z to a Claude coding agent (model: Opus).

---

You are implementing task T1 of a hackathon project (new code only; do not look at or reuse code from any other project on this machine).

Repo: `~/Work/project/web3/lattice`. Read first: `docs/specs/2026-12-05-lattice-design.md` (sections 4, 5.1, 6, 7) and `docs/plans/2026-12-05-lattice-plan.md` (Global constraints, Review focus, T1). Work ONLY inside `contracts/` (create it as a Foundry project: `forge init --no-git contracts`-style, remove the Counter sample; forge-std as a dependency is fine — since the repo root is the git repo, install forge-std with `forge install foundry-rs/forge-std` from inside `contracts/` or, if submodules get awkward, copy nothing by hand: use `--no-git` and vendor via `forge install --no-git`). Another agent is working in `spikes/` and another in `web/`: do not touch those. Do NOT run `git add`/`git commit`; leave the working tree for the coordinator. Do not read any `.env` file. No network transactions.

## Deliverables
- `contracts/foundry.toml`: solc 0.8.28, `evm_version = "cancun"`, optimizer on (200 runs), `via_ir` only if needed.
- `contracts/src/IPqVerifier.sol`: `interface IPqVerifier { function verify(address keyRef, bytes32 digest, bytes calldata sig) external view returns (bool); }`
- `contracts/src/interfaces/ISwapRouter.sol`: the subset of SaucerSwap V2 SwapRouter (Uniswap-V3-style periphery) the vault needs:
  - `struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }`
  - `function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);`
  - `function multicall(bytes[] calldata data) external payable returns (bytes[] memory results);`
  - `function unwrapWHBAR(uint256 amountMinimum, address recipient) external payable;`
  - `function refundETH() external payable;`
- `contracts/src/Vault.sol` implementing spec 5.1. Decisions already made (follow them exactly):
  - Constructor: `(address owner_, IPqVerifier verifier_, address ownerPqKey_, address router_, address whbarToken_, Policy policy_)`. `verifier`, `router`, `whbar` immutable. `ownerPqKey` is the opaque `keyRef` passed to the verifier.
  - `struct Policy { uint256 maxPerTrade; uint256 dailyLimit; uint16 maxSlippageBps; uint32 cooldown; }` — `maxPerTrade` and `dailyLimit` in tinybars of HBAR.
  - `struct Trade { address tokenIn; address tokenOut; uint24 fee; uint256 amountIn; uint256 minOut; uint64 deadline; }`. `address(0)` = HBAR. MVP restriction: exactly one side is HBAR, otherwise revert `UnsupportedPair()`. The non-HBAR token must be in the allowlist, else `TokenNotAllowed(address)`.
  - HBAR value of a trade for the limits: HBAR-in → `amountIn`; token-in (HBAR out) → `minOut`. `minOut == 0` reverts `ZeroMinOut()`.
  - `maxSlippageBps` is stored and exposed for the agent and dashboard; the contract cannot check it against an oracle on testnet, so it is NOT enforced on-chain beyond `minOut > 0`. Put a one-line comment saying so.
  - HBAR-in swap: `router.exactInput{value: amountIn}(ExactInputParams(abi.encodePacked(whbar, fee, tokenOut), address(this), deadline, amountIn, minOut))`. Inside the contract `msg.value` and balances are tinybars on Hedera, so pass `amountIn` unchanged.
  - Token-in (HBAR-out) swap: `IERC20(tokenIn).approve(router, amountIn)` (exact amount; check the bool/handle non-returning), then `router.multicall([exactInput(ExactInputParams(abi.encodePacked(tokenIn, fee, whbar), address(router), deadline, amountIn, minOut)), unwrapWHBAR(minOut, address(this))])`. Vault has `receive() external payable {}`. Never call the WHBAR contract directly and never approve it.
  - After any swap, verify by balance delta that the vault received at least `minOut` of the output asset (revert `InsufficientOutput()`), and emit `Executed(bytes32 indexed recordHash, uint256 indexed proposalId, address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut, bool viaApproval)` (`proposalId` 0 for direct rebalances; proposal ids start at 1).
  - Agent functions (`onlyAgent`: `msg.sender == agent && block.timestamp < agentExpiry`, else `NotAgent()` / `AgentExpired()`; `whenNotPaused` else `Paused()`): `rebalance(Trade calldata t, bytes32 recordHash)` with errors `OverTradeLimit(uint256 value, uint256 max)`, `OverDailyLimit(uint256 wouldUse, uint256 limit)`, `Cooldown(uint256 readyAt)`, `DeadlinePassed()`; `propose(Trade calldata t, bytes32 recordHash) returns (uint256 id)` — validates pair/allowlist/minOut, stores `Proposal { Trade trade; bytes32 recordHash; uint64 expiresAt; Status status }` with `expiresAt = block.timestamp + 1 hours`, emits `Proposed(uint256 indexed id, bytes32 indexed recordHash, Trade trade, uint64 expiresAt)`. Daily usage: `mapping(uint256 day => uint256 used)` keyed by `block.timestamp / 1 days`; cooldown measured from the last successful `rebalance`.
  - Owner functions (`onlyOwner` else `NotOwner()`):
    - `approve(uint256 id, bytes calldata pqSig)`: proposal must be Pending and unexpired (`ProposalNotPending(uint256)`, `ProposalExpired(uint256)`); PQ check; mark Executed BEFORE the external call; execute; limits/cooldown/daily usage are not applied or consumed; pause still blocks. Emits `Approved(uint256 indexed id)` then `Executed`.
    - `reject(uint256 id)` (no PQ) → `Rejected(uint256 indexed id)`.
    - `setPolicy(Policy calldata p, bytes calldata pqSig)`, `setAgent(address agent_, uint64 expiry, bytes calldata pqSig)`, `withdraw(address token, uint256 amount, address payable to, bytes calldata pqSig)` (`address(0)` = HBAR via `call`), `unpause(bytes calldata pqSig)`; `pause()` without PQ. `associate(address token)`: calls HTS system contract `0x0000000000000000000000000000000000000167` `associateToken(address account, address token) returns (int64 responseCode)`; success is 22; also accept "already associated" code 194 (`TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT`); on success add to allowlist and emit `TokenAllowed(address)`. Also `allowToken(address token)` for plain ERC-20s without association (owner only) so tests and non-HTS tokens work.
    - PQ digest: `keccak256(abi.encode(TAG, block.chainid, address(this), pqNonce, <payload hash>))` where TAG is a `bytes32` constant per action (`keccak256("LATTICE_APPROVE")`, `LATTICE_SET_POLICY`, `LATTICE_SET_AGENT`, `LATTICE_WITHDRAW`, `LATTICE_UNPAUSE`) and the payload hash is `keccak256(abi.encode(...action args...))` (for approve: `id` and `keccak256(abi.encode(trade))`). On success `pqNonce++`; on failure revert `BadPqSignature()`. Expose public view helpers `approveDigest(uint256 id)`, `setPolicyDigest(Policy)`, `setAgentDigest(address,uint64)`, `withdrawDigest(address,uint256,address)`, `unpauseDigest()` that return the digest for the CURRENT nonce so the front end never re-implements the encoding.
  - Reentrancy guard on every function that swaps or transfers out. Views: `getProposal(id)`, `usedToday()`, `isTokenAllowed(address)`, `policy()`.
  - No upgradeability, no factory, no OpenZeppelin dependency needed (write a minimal IERC20 interface and guard); keep it small and readable. NatSpec one-liners on external functions.
- `contracts/test/mocks/MockRouter.sol` (configurable rate; pulls tokenIn via transferFrom or takes value; for token→HBAR holds the "unwrapped" HBAR and sends it in `unwrapWHBAR`; a mode that under-delivers to test `InsufficientOutput`; a mode that tries to re-enter), `MockERC20.sol`, `MockPqVerifier.sol` (accepts iff `sig == abi.encodePacked(digest)` for the configured keyRef — so tests prove digest binding), and use `vm.etch`/`vm.mockCall` for the `0x167` precompile.
- `contracts/test/Vault.t.sol` covering the T1 test list in the plan plus the five Review-focus items. Fuzz the limit arithmetic where cheap.

## Verify
`forge build --sizes` (Vault runtime must be well under 24,576 bytes — report it) and `forge test -vv` all green. Run `forge fmt`.

## Report (final message, short)
Status (DONE / DONE_WITH_CONCERNS / BLOCKED), files created, test count and result, Vault runtime size, any deviation from the brief and why, and anything in the brief you think is wrong or risky on real Hedera (e.g. HTS facade `approve` semantics, multicall+unwrap flow), marked as verified-by-test or assumption.
