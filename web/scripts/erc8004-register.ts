/**
 * Register the agent in the ERC-8004 IdentityRegistry on Hedera testnet (chain 296).
 *
 *   pnpm tsx scripts/erc8004-register.ts --config ens.config.json [--force] [--dry-run]
 *
 * Calls register(string agentURI) from the agent key (AGENT_ECDSA_PRIVATE_KEY; needs a little HBAR),
 * with agentURI = `${siteUrl}/agent.json`, the registration file rendered by erc8004-file.ts. The
 * contract mints an ERC-721 to msg.sender and emits Registered(agentId indexed, agentURI, owner indexed);
 * the id is read from that log and printed. Put it in the config as erc8004.agentId.
 *
 * Idempotent: with erc8004.agentId set, ownerOf/tokenURI are checked and the URI is updated only if it
 * differs (setAgentURI). Without an id, an agent that already holds a registry token is not registered
 * again unless --force. Hashio rejects simulations from accounts that do not exist on Hedera, so a dry
 * run from a new key simulates from an existing token holder and says so.
 * Env: AGENT_ECDSA_PRIVATE_KEY, HEDERA_RPC_URL (optional).
 */
import { encodeFunctionData, formatEther, parseEventLogs, type Address, type Hex } from "viem";
import { ensConfigSchema } from "../src/lib/ens/config";
import { ERC8004_HEDERA_TESTNET, erc8004IdentityRegistryAbi } from "../src/lib/ens/contracts";
import { agentUri } from "../src/lib/ens/erc8004";
import {
  args,
  describeSigner,
  explainError,
  fail,
  hederaPublic,
  hederaTestnet,
  readJson,
  sendSteps,
  signerFromEnv,
  type Step,
} from "./ens-lib";

const REG = ERC8004_HEDERA_TESTNET.identityRegistry;

async function main() {
  const a = args({ config: { type: "string" }, force: { type: "boolean", default: false } });
  if (a.help || !a.config) {
    console.log(
      "usage: tsx scripts/erc8004-register.ts --config ens.config.json [--force] [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  const dryRun = a["dry-run"]!;
  const cfg = ensConfigSchema.parse(readJson(a.config));
  const uri = agentUri(cfg);
  const client = hederaPublic();
  const chainId = await client.getChainId();
  if (chainId !== ERC8004_HEDERA_TESTNET.chainId)
    fail(`HEDERA_RPC_URL is chain ${chainId}, expected 296`);
  const signer = signerFromEnv("AGENT_ECDSA_PRIVATE_KEY", dryRun);
  const agent = signer.account.address;
  const balance = await client.getBalance({ address: agent });
  console.log(
    `ERC-8004 registration on Hedera testnet${dryRun ? " [dry run: nothing is sent]" : ""}`,
  );
  console.log(
    `  registry ${REG} (${await client.readContract({ address: REG, abi: erc8004IdentityRegistryAbi, functionName: "name" })})`,
  );
  console.log(
    `  ${describeSigner("agent", "AGENT_ECDSA_PRIVATE_KEY", signer)}; balance ${formatEther(balance)} HBAR`,
  );
  console.log(`  agentURI ${uri}`);

  let step: Step;
  if (cfg.erc8004.agentId) {
    const id = BigInt(cfg.erc8004.agentId);
    const [holder, current] = await Promise.all([
      client.readContract({
        address: REG,
        abi: erc8004IdentityRegistryAbi,
        functionName: "ownerOf",
        args: [id],
      }),
      client.readContract({
        address: REG,
        abi: erc8004IdentityRegistryAbi,
        functionName: "tokenURI",
        args: [id],
      }),
    ]);
    if (holder.toLowerCase() !== agent.toLowerCase())
      fail(`agent ${id} is held by ${holder}, not ${agent}`);
    if (current === uri) {
      console.log(`  agent ${id} is registered with this URI; nothing to do.`);
      return;
    }
    console.log(`  agent ${id} has URI ${current}; updating`);
    step = {
      label: `setAgentURI(${id})`,
      from: agent,
      to: REG,
      data: encodeFunctionData({
        abi: erc8004IdentityRegistryAbi,
        functionName: "setAgentURI",
        args: [id, uri],
      }),
    };
  } else {
    const held = await client.readContract({
      address: REG,
      abi: erc8004IdentityRegistryAbi,
      functionName: "balanceOf",
      args: [agent],
    });
    if (held > BigInt(0) && !a.force) {
      fail(
        `agent already holds ${held} registry token(s); find the id on ${ERC8004_HEDERA_TESTNET.explorer}/account/${agent} and set erc8004.agentId, or pass --force`,
      );
    }
    step = {
      label: "register(agentURI)",
      from: agent,
      to: REG,
      data: encodeFunctionData({
        abi: erc8004IdentityRegistryAbi,
        functionName: "register",
        args: [uri],
      }),
    };
  }

  // Simulate with eth_call + eth_estimateGas (the Hedera relay does not offer eth_simulateV1).
  let from: Address = agent;
  if (balance === BigInt(0)) {
    if (!dryRun)
      fail(
        `agent ${agent} has no HBAR on Hedera testnet (fund it from https://portal.hedera.com/faucet)`,
      );
    if (step.label.startsWith("setAgentURI"))
      fail("cannot simulate setAgentURI from an unfunded agent");
    from = await client.readContract({
      address: REG,
      abi: erc8004IdentityRegistryAbi,
      functionName: "ownerOf",
      args: [BigInt(1)],
    });
    console.log(
      `  agent account does not exist on Hedera yet: simulating from an existing token holder ${from} instead`,
    );
  }
  let ret: Hex | undefined;
  let gas: bigint;
  try {
    ({ data: ret } = await client.call({ account: from, to: step.to, data: step.data }));
    gas = await client.estimateGas({ account: from, to: step.to, data: step.data });
  } catch (e) {
    fail(`${step.label} would revert: ${explainError(e)}`);
  }
  const gasPrice = await client.getGasPrice();
  const nextId = step.label === "register(agentURI)" && ret ? BigInt(ret) : undefined;
  console.log(
    `  simulation ok: ${step.label}, gas ${gas}, about ${formatEther(gas * gasPrice)} HBAR at ${formatEther(gasPrice, "gwei")} gwei`,
  );
  if (nextId !== undefined)
    console.log(
      `  the next agent id would be ${nextId} (the real id is read from the Registered log)`,
    );
  if (dryRun) return;

  console.log("\nSending:");
  const [receipt] = await sendSteps(
    client,
    hederaTestnet,
    signer.account,
    [step],
    ERC8004_HEDERA_TESTNET.explorer,
  );
  if (step.label === "register(agentURI)") {
    const [ev] = parseEventLogs({
      abi: erc8004IdentityRegistryAbi,
      eventName: "Registered",
      logs: receipt.logs,
    });
    if (!ev) fail("no Registered event in the receipt");
    console.log(`\nAgent id: ${ev.args.agentId}`);
    console.log(
      `Set "erc8004": { "agentId": "${ev.args.agentId}" } in ${a.config}, then run erc8004-file.ts and ens-records.ts.`,
    );
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
