# Lattice web

The Next.js app for Lattice: the agent's dashboard, the public verify page, the agent itself (as server routes), and the deploy and ENS scripts. Design and plans are in `../docs/`.

## Pages

- `/`: the vault and its agent. It shows balances, value split, the HBAR and USDC limits with today's usage, the Chainlink signal, and the decision log, checked in the browser against the agent's ML-DSA key. It also covers pending proposals with Approve and Reject, "Run the agent now", owner key management and owner controls.
  - One configured value: the agent's ENS name (`NEXT_PUBLIC_AGENT_ENS_NAME`, or `?name=` in the URL). The key, the log topic (`agent-log`) and the vault (`agent-vault`) are resolved from that name.
  - Site config is a fallback only, and it is labelled "from site config (reason)".
- `/verify`: public, no wallet. It takes any ENS name, resolves its records live on Sepolia, then runs these checks:
  - it reads the HCS topic the name points at;
  - it checks every signature and the hash chain from the genesis record;
  - it matches each action with the event emitted by the vault the name publishes, comparing sender, target, record hash and trade.
  - Anything that cannot be checked is shown as neutral, never as a pass.
- `/agent-public.json`: the agent's public key as committed in `agent-public.json` (fallback while the name has no `pq-key` record).
- `/api/state`, `/api/tick`: vault and market state for the dashboard, and one agent run (rate-limited; scheduler uses a bearer secret).

## Scripts

```sh
pnpm install
pnpm dev               # local app (reads .env / .env.local)
pnpm check             # format:check + lint + typecheck + test (what CI runs, plus build)
pnpm build
pnpm format            # Prettier
```

Agent and deployment: `pnpm agent:keys | agent:topic | agent:tick | agent:read | agent:sync-abi`, `pnpm owner:keygen`, `pnpm deploy:pq | deploy:keystore | deploy:vault`, `pnpm smoke:vault`. The ENS and ERC-8004 scripts are `scripts/ens-*.ts` and `scripts/erc8004-*.ts` (run with `pnpm tsx`).

## Environment

`.env.example` lists every name; values never go in the repo.

- Server secrets (agent host only): `ANTHROPIC_API_KEY`, `AGENT_ECDSA_PRIVATE_KEY`, `AGENT_MLDSA_SECRET_KEY`, `TICK_SECRET` / `CRON_SECRET`, plus the deploy keys used by the scripts.
- Server config: `VAULT_ADDRESS`, `HCS_TOPIC_ID`, `AGENT_ENS_NAME`, `HEDERA_RPC_URL`, `HEDERA_MIRROR_URL`, `SEPOLIA_RPC_URL`, and the optional overrides listed in `.env.example`.
- Public (inlined into the browser bundle; never secrets):
  - `NEXT_PUBLIC_AGENT_ENS_NAME`: the agent's name, the only value the dashboard needs.
  - `NEXT_PUBLIC_HCS_TOPIC_ID` and `NEXT_PUBLIC_VAULT_ADDRESS`: fallbacks when the name does not provide them.
  - Optional `NEXT_PUBLIC_HEDERA_RPC_URL`, `NEXT_PUBLIC_HEDERA_MIRROR_URL` and `NEXT_PUBLIC_SEPOLIA_RPC_URL`.
- Deployment switches: `AGENT_API_URL`, `AGENT_HOST=1` and `NEXT_OUTPUT=standalone` (see below).

## Deployment: two hosts

1. **Site (no keys)**, e.g. Vercel: the pages, `/api/state` and `/agent-public.json`. Set `AGENT_API_URL` to the agent host; `/api/tick` is then forwarded there (`next.config.ts`). This deployment holds no agent keys.
2. **Agent host**: the same app built with `NEXT_OUTPUT=standalone` and run with `AGENT_HOST=1`. It holds the agent's keys and serves `/api/tick` for the scheduler and the "Run the agent now" button.

The owner's ML-DSA key never reaches either host: it lives encrypted in the owner's browser (IndexedDB, PBKDF2 + AES-GCM). That is demo-grade custody.
