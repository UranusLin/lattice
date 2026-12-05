/**
 * Deploys the Vault and prepares it for the demo (state: web/deployments/hedera-testnet.json):
 *   7. new Vault(owner, adapter, keyStore, SaucerSwap V2 router, WHBAR token, policy)
 *   8. associate(USDC)                       (owner only: skipped with a note if OWNER_ADDRESS is not the deployer)
 *   9. fund the vault with --fund-hbar (default 30) by a plain EVM value transfer (runs receive())
 *  10. send --agent-hbar (default 10) to the agent address for gas (creates its hollow account)
 *  11. setAgent(agent, now + 7 days, pqSig) signed with the owner ML-DSA key over vault.setAgentDigest(...)
 * Policy (tinybars): maxPerTrade 5 HBAR, dailyLimit 20 HBAR, maxSlippageBps 300, cooldown 60 s.
 *
 *   pnpm tsx scripts/deploy-vault.ts [--dry-run] [--agent 0x..] [--fund-hbar 30] [--agent-hbar 10]
 * Env: DEPLOYER_PRIVATE_KEY, OWNER_ADDRESS (optional), HEDERA_RPC_URL, PQ_LEVEL, SAUCER_ROUTER / WHBAR_TOKEN /
 * USDC_TOKEN (optional overrides). Agent address from --agent or web/agent-public.json ({ alg, publicKey, address }).
 */
import { existsSync, readFileSync } from "node:fs";
import {
  encodeDeployData,
  encodeFunctionData,
  getAddress,
  isAddress,
  type Address,
  type Hex,
} from "viem";
import {
  ADDR,
  AGENT_PUBLIC_FILE,
  artifact,
  assertCodeSize,
  codeSize,
  gasPrice,
  hashscanContract,
  hbarToTinybars,
  loadEnv,
  parseArgs,
  publicClient,
  readState,
  recordTo,
  send,
  tinybarsToWeibars,
  walletFor,
  weibarsToHbar,
  writeState,
  type Clients,
} from "./lib/hedera";
import { loadOwnerKey, ownerSign, pqLevel } from "./lib/owner-key";

const POLICY = {
  maxPerTrade: hbarToTinybars(5),
  dailyLimit: hbarToTinybars(20),
  maxSlippageBps: 300,
  cooldown: 60,
} as const;
const AGENT_TTL = 7n * 24n * 3600n;

function agentAddress(opt: string | undefined): Address | undefined {
  if (opt) {
    if (!isAddress(opt)) throw new Error("--agent is not an address");
    return getAddress(opt);
  }
  if (!existsSync(AGENT_PUBLIC_FILE)) return undefined;
  const raw = JSON.parse(readFileSync(AGENT_PUBLIC_FILE, "utf8")) as {
    address?: string;
    agentAddress?: string;
  };
  const j = { address: raw.address ?? raw.agentAddress };
  if (!j.address || !isAddress(j.address))
    throw new Error(`${AGENT_PUBLIC_FILE} has no valid address`);
  return getAddress(j.address);
}

async function main(): Promise<void> {
  loadEnv();
  const args = parseArgs();
  const dryRun = args.flags.has("dry-run");
  const fundHbar = Number(args.opts.get("fund-hbar") ?? 30);
  const agentHbar = Number(args.opts.get("agent-hbar") ?? 10);
  const agent = agentAddress(args.opts.get("agent"));
  const alg = pqLevel();
  const pub = publicClient();
  const { wallet, account } = walletFor("DEPLOYER_PRIVATE_KEY", dryRun);
  const state = readState();
  const vaultArt = artifact("Vault.sol", "Vault");
  const price = await gasPrice(pub);

  const ownerEnv = process.env.OWNER_ADDRESS;
  const owner = ownerEnv ? getAddress(ownerEnv) : account?.address;
  const adapter = state.pq?.adapter;
  const keyStore = state.keystore?.address;
  const policyTuple = POLICY;

  if (dryRun) {
    const data = encodeDeployData({
      abi: vaultArt.abi,
      bytecode: vaultArt.bytecode,
      args: [
        owner ?? "0x000000000000000000000000000000000000dEaD",
        adapter ?? "0x000000000000000000000000000000000000dEaD",
        keyStore ?? "0x000000000000000000000000000000000000dEaD",
        ADDR.router,
        ADDR.whbar,
        policyTuple,
      ],
    });
    const g = await pub.estimateGas({ data, account: account?.address });
    console.log(
      `Vault deploy (${(data.length - 2) / 2} B initcode): estimate ${g} gas = ${weibarsToHbar(g * price)} HBAR`,
    );
    console.log(
      `router ${ADDR.router} code ${await codeSize(pub, ADDR.router)} B; USDC ${ADDR.usdc} code ${await codeSize(pub, ADDR.usdc)} B`,
    );
    console.log(
      `plan: associate(USDC), fund ${fundHbar} HBAR, agent ${agent ?? "(none yet)"} gets ${agentHbar} HBAR, setAgent 7 days`,
    );
    return;
  }

  if (!adapter || !keyStore || !state.keystore?.sealed)
    throw new Error("run deploy-pq and deploy-keystore first");
  if (state.pq?.alg !== alg) throw new Error(`state stack is ${state.pq?.alg}, PQ_LEVEL is ${alg}`);
  if (!owner) throw new Error("no owner");
  const c = { pub, wallet, account } as Required<Clients>;
  const rec = recordTo(state);
  const read = <T>(functionName: string, a: readonly unknown[] = []) =>
    pub.readContract({ address: vault, abi: vaultArt.abi, functionName, args: a }) as Promise<T>;
  const call = (label: string, functionName: string, a: readonly unknown[]) =>
    send(
      c,
      { label, to: vault, data: encodeFunctionData({ abi: vaultArt.abi, functionName, args: a }) },
      rec,
    );

  // 7. vault
  let vault = state.vault?.address as Address;
  if (vault && (await codeSize(pub, vault)) > 0) console.log(`vault already at ${vault}`);
  else {
    const data = encodeDeployData({
      abi: vaultArt.abi,
      bytecode: vaultArt.bytecode,
      args: [owner, adapter, keyStore, ADDR.router, ADDR.whbar, policyTuple],
    });
    const r = await send(c, { label: "deploy Vault", data }, rec);
    vault = r.receipt.contractAddress as Address;
    state.vault = { address: vault, owner };
    writeState(state);
  }
  await assertCodeSize(pub, vault, vaultArt.deployedSize, "Vault");
  const isOwner = (await read<Address>("owner")) === c.account.address;

  // 8. associate USDC
  if (await read<boolean>("isTokenAllowed", [ADDR.usdc]))
    console.log("USDC already associated/allowed");
  else if (!isOwner)
    console.log(
      "SKIP associate(USDC): the deployer is not the vault owner; the owner must call it",
    );
  else {
    await call("vault.associate(USDC)", "associate", [ADDR.usdc]);
    state.vault = { ...state.vault, associated: [ADDR.usdc] };
    writeState(state);
  }

  // 9. fund
  if (state.vault?.funded) console.log(`vault already funded (${state.vault.funded} HBAR)`);
  else if (fundHbar > 0) {
    const value = tinybarsToWeibars(hbarToTinybars(fundHbar));
    await send(c, { label: `fund vault ${fundHbar} HBAR`, to: vault, data: "0x", value }, rec);
    state.vault = { ...state.vault, funded: String(fundHbar) };
    writeState(state);
  }
  console.log(`vault balance ${weibarsToHbar(await pub.getBalance({ address: vault }))} HBAR`);

  if (!agent) {
    console.log(
      "no agent address (--agent or web/agent-public.json): stopping before agent funding and setAgent",
    );
    return;
  }

  // 10. agent gas money
  if (state.vault?.agentFunded === agent) console.log("agent already funded");
  else if (agentHbar > 0) {
    const value = tinybarsToWeibars(hbarToTinybars(agentHbar));
    await send(c, { label: `fund agent ${agentHbar} HBAR`, to: agent, data: "0x", value }, rec);
    state.vault = { ...state.vault, agentFunded: agent };
    writeState(state);
  }

  // 11. setAgent with the owner's PQ signature
  const block = await pub.getBlock();
  const [curAgent, curExpiry] = [await read<Address>("agent"), await read<bigint>("agentExpiry")];
  if (curAgent === agent && curExpiry > block.timestamp + 24n * 3600n) {
    console.log(`agent already set until ${new Date(Number(curExpiry) * 1000).toISOString()}`);
  } else if (!isOwner) console.log("SKIP setAgent: the deployer is not the vault owner");
  else {
    const owner = loadOwnerKey();
    if (owner.alg !== alg) throw new Error(`owner key is ${owner.alg}, stack is ${alg}`);
    const expiry = block.timestamp + AGENT_TTL;
    const digest = await read<Hex>("setAgentDigest", [agent, expiry]);
    const sig = ownerSign(owner, digest);
    await call("vault.setAgent (PQ-signed)", "setAgent", [agent, expiry, sig]);
    state.vault = { ...state.vault, agent, agentSetUntil: Number(expiry) };
    writeState(state);
  }
  console.log(`vault ready: ${hashscanContract(vault)}`);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
