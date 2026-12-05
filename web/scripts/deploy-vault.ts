/**
 * Deploys the Vault and prepares it for the demo (state: web/deployments/hedera-testnet.json):
 *   7. new Vault(owner, adapter, keyStore, SaucerSwap V2 router, WHBAR token, policy)
 *   8. associate(USDC, cfg, pqSig): pinned pool fee and agent sell caps in USDC units, PQ-signed over
 *      vault.allowTokenDigest(...) (owner only: skipped with a note if OWNER_ADDRESS is not the deployer)
 *   9. fund the vault with --fund-hbar (default 30) by a plain EVM value transfer (runs receive())
 *  10. send --agent-hbar to the agent address for gas (default 10, or 0 if it already holds > 20 HBAR)
 *  11. setAgent(agent, now + 7 days, pqSig) signed with the owner ML-DSA key over vault.setAgentDigest(...)
 * Policy (tinybars): maxPerTrade 5 HBAR, dailyLimit 20 HBAR, maxSlippageBps 300, cooldown 60 s.
 *
 * USDC config defaults: fee 3000, maxInPerTrade 10 USDC, dailyInLimit 40 USDC.
 *
 *   pnpm tsx scripts/deploy-vault.ts [--dry-run] [--new] [--agent 0x..] [--fund-hbar 30] [--agent-hbar n]
 *                                    [--usdc-fee 3000] [--usdc-max-in 10] [--usdc-daily-in 40]
 * --new moves the current `vault` entry of the state file (and its txs) to `previousVaults` and deploys a fresh one;
 * the old vault keeps its funds until deploy-migrate.ts moves them.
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
  isVaultTx,
  loadEnv,
  waitUntil,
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
const USDC_UNIT = 1_000_000n; // 6 decimals

/** Whole-or-fractional USDC amount from a flag, in USDC units. */
function usdcUnits(v: string | undefined, dflt: number): bigint {
  const n = v === undefined ? dflt : Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`bad USDC amount ${v}`);
  return BigInt(Math.round(n * 1e6));
}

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
  if (!Number.isFinite(fundHbar) || fundHbar < 0) throw new Error("bad --fund-hbar");
  const agentHbarOpt = args.opts.get("agent-hbar");
  const agent = agentAddress(args.opts.get("agent"));
  const usdcCfg = {
    allowed: true,
    fee: Number(args.opts.get("usdc-fee") ?? 3000),
    maxInPerTrade: usdcUnits(args.opts.get("usdc-max-in"), 10),
    dailyInLimit: usdcUnits(args.opts.get("usdc-daily-in"), 40),
  };
  if (!Number.isInteger(usdcCfg.fee) || usdcCfg.fee <= 0) throw new Error("bad --usdc-fee");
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
      `plan: ${args.flags.has("new") ? "retire current vault, " : ""}associate(USDC, fee ${usdcCfg.fee}, max in ${usdcCfg.maxInPerTrade}, daily in ${usdcCfg.dailyInLimit}), fund ${fundHbar} HBAR, agent ${agent ?? "(none yet)"} gets ${agentHbarOpt ?? "auto"} HBAR, setAgent 7 days`,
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

  // --new: retire the current vault entry (funds stay in it until deploy-migrate.ts)
  if (args.flags.has("new") && state.vault?.address) {
    const old = state.vault;
    const txs = state.txs.filter((t) => isVaultTx(t.label));
    state.previousVaults = [
      ...(state.previousVaults ?? []),
      { ...old, retiredAt: new Date().toISOString(), txs },
    ];
    state.txs = state.txs.filter((t) => !isVaultTx(t.label));
    state.vault = undefined;
    writeState(state);
    console.log(`moved vault ${old.address} to previousVaults; deploying a new one`);
  }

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

  // 8. associate USDC with its pinned fee and sell caps, PQ-signed
  const ownerKey = isOwner ? loadOwnerKey() : undefined;
  if (ownerKey && ownerKey.alg !== alg)
    throw new Error(`owner key is ${ownerKey.alg}, stack is ${alg}`);
  if (await read<boolean>("isTokenAllowed", [ADDR.usdc]))
    console.log("USDC already associated/allowed");
  else if (!ownerKey)
    console.log(
      "SKIP associate(USDC): the deployer is not the vault owner; the owner must call it",
    );
  else {
    const digest = await read<Hex>("allowTokenDigest", [
      ADDR.usdc,
      usdcCfg.fee,
      usdcCfg.maxInPerTrade,
      usdcCfg.dailyInLimit,
    ]);
    const sig = ownerSign(ownerKey, digest);
    const nonce = await read<bigint>("pqNonce");
    await call("vault.associate(USDC, cfg) (PQ-signed)", "associate", [ADDR.usdc, usdcCfg, sig]);
    await waitUntil(
      "pqNonce after associate",
      () => read<bigint>("pqNonce"),
      (n) => n > nonce,
    );
    state.vault = {
      ...state.vault,
      associated: [ADDR.usdc],
      tokenConfigs: {
        [ADDR.usdc]: {
          fee: usdcCfg.fee,
          maxInPerTrade: usdcCfg.maxInPerTrade.toString(),
          dailyInLimit: usdcCfg.dailyInLimit.toString(),
        },
      },
    };
    writeState(state);
  }
  const cfg = await read<readonly [boolean, number, bigint, bigint]>("tokenConfig", [
    ADDR.usdc,
  ]).then(([allowed, fee, maxInPerTrade, dailyInLimit]) => ({
    allowed,
    fee,
    maxInPerTrade,
    dailyInLimit,
  }));
  console.log(
    `USDC config on chain: allowed ${cfg.allowed}, fee ${cfg.fee}, maxInPerTrade ${Number(cfg.maxInPerTrade) / Number(USDC_UNIT)} USDC, dailyInLimit ${Number(cfg.dailyInLimit) / Number(USDC_UNIT)} USDC`,
  );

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

  // 10. agent gas money (none by default if the agent already holds more than 20 HBAR)
  const agentBal = await pub.getBalance({ address: agent });
  const agentHbar =
    agentHbarOpt !== undefined
      ? Number(agentHbarOpt)
      : agentBal > tinybarsToWeibars(hbarToTinybars(20))
        ? 0
        : 10;
  console.log(`agent ${agent} holds ${weibarsToHbar(agentBal)} HBAR; sending ${agentHbar}`);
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
  else if (ownerKey) {
    const owner = ownerKey;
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
