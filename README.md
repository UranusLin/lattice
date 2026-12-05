# Lattice

A DeFi treasury agent on Hedera whose authority is post-quantum.

The agent rebalances a vault between HBAR and USDC on SaucerSwap. Small moves run on a short-lived key inside on-chain limits. Large moves are only proposed, and execute after the owner approves them with an ML-DSA (FIPS 204) signature. Every decision the agent makes is signed with ML-DSA and written to the Hedera Consensus Service. The agent's ENS name publishes its post-quantum public key, so anyone can resolve the name and check the log.

Built from scratch for ETHGlobal Agentic Markets (December 2026). Work in progress: see `docs/specs/` for the design and `docs/plans/` for the build plan.

## Status

Nothing is deployed yet. This section will list contract addresses, the HCS topic, the ENS names and the live demo URL.

## AI usage

This project is built with Claude Code (Anthropic). I direct the design and review the output; Claude writes most of the code and documents from specs that are committed in this repository.

- `docs/specs/` holds the design documents, written before the code.
- `docs/plans/` holds the implementation plans the code was written from.
- `docs/ai/` holds the prompts given to coding and research agents.
- The agent at runtime uses the Claude API to make its rebalancing decisions. The contract limits what any decision can do.

Third-party code is vendored under `lib/` directories with its licence and upstream commit, and is listed in this README once it is added.
