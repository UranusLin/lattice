# T2 web scaffold core lib

Sent 2026-12-05T04:35:46.632Z to a Claude coding agent (model: Opus).

---

You are implementing task T2 of a hackathon project (new code only; do not look at or reuse code from any other project on this machine).

Repo: `~/Work/project/web3/lattice`. Read first: `docs/specs/2026-12-05-lattice-design.md` (sections 5.2 record format, 5.3 ENS) and `docs/plans/2026-12-05-lattice-plan.md` (Global constraints, Review focus, T2). Work ONLY inside `web/`. Other agents are working in `contracts/` and `spikes/`: do not touch those. Do NOT run `git add`/`git commit`. Do not read any `.env` file. No network transactions (reading public docs over HTTP is fine).

## Deliverables
1. `web/`: a Next.js app (latest stable, App Router, TypeScript strict, `src/` dir, pnpm, no Tailwind decision needed yet — plain CSS modules or nothing; a placeholder home page with one line of text is enough; UI comes later). Before writing Next.js code read the version-matched docs bundled at `web/node_modules/next/dist/docs/` rather than relying on memory. Add vitest (`pnpm test` runs it once, non-watch), `pnpm typecheck` (`tsc --noEmit`), `pnpm lint` if the scaffold gives it for free. `web/.env.example` with NAMES only (leave values empty): `ANTHROPIC_API_KEY`, `HEDERA_RPC_URL`, `HEDERA_OPERATOR_ID`, `AGENT_ECDSA_PRIVATE_KEY`, `AGENT_MLDSA_SECRET_KEY`, `VAULT_ADDRESS`, `HCS_TOPIC_ID`, `SEPOLIA_RPC_URL`, `ENS_OWNER_PRIVATE_KEY`, `AGENT_ENS_NAME`, `TICK_SECRET`.
   Dependencies: `@noble/post-quantum` (0.7.x), `@noble/hashes`, `viem` (>= 2.35), `vitest`. Do not add others without need.
2. `web/src/lib/pq.ts` — thin wrapper over `@noble/post-quantum` ML-DSA (check the real export names/paths in the installed package: in 0.7 it should be `@noble/post-quantum/ml-dsa.js` exporting `ml_dsa44`, `ml_dsa65`, `ml_dsa87`; confirm argument order of `sign`/`verify`, which changed between versions — read the package README in node_modules):
   - `type PqAlg = 'ML-DSA-44' | 'ML-DSA-65'`
   - `generateKey(alg, seed?: Uint8Array): { publicKey: Uint8Array; secretKey: Uint8Array }`
   - `sign(alg, secretKey, message: Uint8Array): Uint8Array` (pure ML-DSA, empty context, default hedged signing)
   - `verify(alg, publicKey, message, signature): boolean` (never throws: malformed input → false)
   - `toBase64(bytes)`, `fromBase64(str)` that work in both browser and Node (no `Buffer` in the code path).
   - export the sizes per alg (`PQ_SIZES[alg] = { publicKey, secretKey, signature }`) taken from the library, not typed by hand.
3. `web/src/lib/records.ts` — the decision log format:
   - `type AgentRecord = { v: 1; kind: 'decision' | 'outcome'; agent: string; seq: number; ts: number; prev: `0x${string}`; inputs?: Json; decision?: Json; tx?: `0x${string}`; status?: string; reason?: string; ref?: `0x${string}` }` (`ref` = hash of the decision record an outcome refers to). `prev` for seq 0 is 32 zero bytes.
   - `canonicalize(value: Json): string` — deterministic JSON: object keys sorted by UTF-16 code unit order recursively, no whitespace, arrays in order, reject (throw) `undefined`, functions, non-finite numbers, non-integer numbers (amounts must be strings — document this), `bigint`. Omit absent optional keys rather than writing null.
   - `recordHash(record): 0x…` = keccak256 of the UTF-8 bytes of `canonicalize(record)` (use viem or @noble/hashes keccak_256).
   - `type Envelope = { r: AgentRecord; alg: PqAlg; sig: string /* base64 */ }`
   - `signRecord(record, alg, secretKey): Envelope` — the ML-DSA message is the UTF-8 bytes of `canonicalize(record)`.
   - `verifyEnvelope(env, publicKey): boolean`
   - `encodeEnvelope(env): string` / `decodeEnvelope(str): Envelope` (JSON; decode validates shape strictly and throws a typed error on anything unexpected).
   - `verifyChain(envelopes: Envelope[], publicKey): { index: number; seq: number; hash: 0x…; sigOk: boolean; prevOk: boolean; seqOk: boolean }[]` — checks each signature, that `seq` increases by exactly 1, and that `prev` equals the hash of the previous record; never throws on bad data.
4. `web/src/lib/erc7930.ts` — ERC-7930 interoperable address (binary) for EVM chains: `encodeEvm(chainId: number | bigint, address?: `0x${string}`): `0x${string}`` producing `0x0001` (version) + `0000` (chain type eip155) + 1 byte chain-reference length + minimal big-endian chain id bytes + 1 byte address length (`14` or `00` when no address) + address. `decodeEvm(hex)` inverse; `splitConcatenated(hex): decoded[]` for ENSIP-31 lists (throw on any malformed entry).
   Test vectors (must pass exactly):
   - mainnet + `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` → `0x000100000101148004a169fb4a3325136eb29fa0ceb6d2e539a432`
   - Sepolia (11155111) + `0x8004A818BFB912233c491871b3d84c89A494BD9e` → `0x0001000003aa36a7148004a818bfb912233c491871b3d84c89a494bd9e`
   - Hedera testnet (296) + same address → `0x00010000020128148004a818bfb912233c491871b3d84c89a494bd9e`
   - native asset on chain 1 (no address) → `0x00010000010100`
   - ENSIP-31 spec example list: `0x00010000010114a0b86991c6218b36c1d19d4a2e9eb0ce3606eb480001000002210514833589fcd6edb6e08f4c7c32d4f71b54bda0291300010000010100` = [USDC on chain 1, USDC `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913` on Base 8453, native on chain 1].
5. `web/src/lib/ensip.ts`:
   - `agentRegistrationKey(registry7930Hex, agentId: string | bigint): string` → `agent-registration[<hex lowercase with 0x>][<id>]` (ENSIP-25; reject ids containing `[` or `]`).
   - `agentEndpointKey(protocol: string)` → `agent-endpoint[<protocol>]` (ENSIP-26).
   - `evmCoinType(chainId): bigint` = `0x80000000 | chainId` (ENSIP-11; throw if chainId ≥ 2^31). Hedera testnet 296 → 2147483944.
   - ENSIP-28: `accountsKey(chainId)` → `accounts[<base-10 chain id>]`; `accountProofKey(chainId, account)` → `accounts[<id>][<0x lowercase address>]`; `encodeAccounts(addresses[])` → `abi.encode(address,address,…)` as consecutive 32-byte words (use viem `encodeAbiParameters` with one `address` param per entry; NOT a dynamic array); `encodeAccountsChains(chainIds[])` likewise with uint256; `consentTypedData({ node, nameChainId, accountChainId, account, expiresAt })` returning a viem-compatible typed-data object with domain `{ name: 'ENS Name Owned Accounts', version: '1', chainId: nameChainId }` (no verifyingContract), primaryType `Consent`, type `Consent { bytes32 node; uint256 accountChainId; address account; uint256 expiresAt; }`; `encodeAccountProof(expiresAt, signature)` → `abi.encode(uint256, bytes)`. Test: the EIP-712 domain separator for Sepolia (chainId 11155111) must equal `0x0e8de794261382cbb6e04b05bebc36d7e32e3461ee7f992d81fb7236a1419cd6` (given in the ENSIP-28 spec; compute with viem `hashDomain`/`domainSeparator`). You may fetch https://docs.ens.domains/ensip/25, /26, /28, /31 to double-check formats; if a spec page contradicts this brief, follow the spec and say so in your report.
   - ENSIP-31: `encodePaymentPreference(entries: { chainId: number; token?: `0x${string}` }[])` → concatenated ERC-7930 hex; `decodePaymentPreference(hex)`.
   - project-defined keys as exported constants: `PQ_KEY_RECORD = (alg: PqAlg) => `pq-key[${alg.toLowerCase()}]`` (e.g. `pq-key[ml-dsa-65]`), `AGENT_LOG_RECORD = 'agent-log'`, plus `formatLogPointer(network: 'testnet' | 'mainnet', topicId: string)` → `hedera:testnet:0.0.123` and its parser.
   - `dnsEncodeName(name: string): `0x${string}`` (normalize with viem's `normalize`, then DNS wire format; ENSv2 resolver setters take this as `bytes name`).
6. Vitest tests next to the code (`*.test.ts`): everything above, including tamper detection (flip one byte of sig / change one field → false), canonical JSON stability (same object with keys in different insertion order → same string and hash), chain breaks (missing record, wrong prev, repeated seq), malformed envelope decode, base64 round trip, and a cross-check that a signature produced by `pq.sign` verifies with the raw library call and vice versa.

## Verify
`pnpm install`, `pnpm typecheck`, `pnpm test`, `pnpm build` all pass from `web/`.

## Report (final message, short)
Status (DONE / DONE_WITH_CONCERNS / BLOCKED), versions installed (next, viem, @noble/post-quantum, node), test count, the exact noble API you ended up calling (import path and argument order), any deviation from this brief and why, and anything you could not verify.
