/**
 * Write every Lattice record on the agent name's own Permissioned Resolver (spec 5.3).
 *
 *   pnpm tsx scripts/ens-records.ts --name <agent name> --config ens.config.json
 *        [--public agent-public.json] [--consent agent-consent.json] [--force-delegated] [--dry-run]
 *
 * Records: addr 60 and Hedera testnet coin type -> agent address; text agent-context,
 * agent-endpoint[web] (and [mcp] if configured), agent-log, agent-registry (project helper) and the
 * ENSIP-25 agent-registration[...][id] = "1" (once erc8004.agentId is in the config); data
 * accounts[296], accounts-chains, accounts[296][<agent>] (ENSIP-28 proof from ens-consent),
 * payment-preference (HBAR + configured tokens on 296), pq-key[ml-dsa-65] (raw key from agent-public.json).
 *
 * Also text agent-vault = eip155:296:<vault> (project-defined) when hedera.vault is in the config.
 *
 * Idempotent: each record is read from the resolver first and only changed records are written.
 * Records delegated to the agent (agent-context, agent-endpoint[web]) are written only while empty
 * on chain, so the owner does not overwrite what the agent wrote; --force-delegated overrides that.
 * Gas is measured per record by simulation, and records are grouped into multicalls under 8M gas
 * each (the 1952-byte pq-key alone is about 6.9M). Env: ENS_OWNER_PRIVATE_KEY, SEPOLIA_RPC_URL.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { namehash, zeroAddress, type Hex } from "viem";
import { privateKeyToAccount, generatePrivateKey } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  DELEGATED_TEXT_KEYS,
  agentRecords,
  recordLabel,
  splitByGas,
  type RecordSpec,
} from "../src/lib/ens/build";
import {
  agentConsentSchema,
  agentName as cfgAgentName,
  ensConfigSchema,
  parseAgentPublic,
  type AgentPublic,
} from "../src/lib/ens/config";
import { SEPOLIA_CHAIN_ID } from "../src/lib/ens/contracts";
import { verifyConsentProof } from "../src/lib/ens/decode";
import { HEDERA_REGISTRY_7930 } from "../src/lib/ens/erc8004";
import { readRecordDirect } from "../src/lib/ens/read";
import { generateKey } from "../src/lib/pq";
import {
  SAFE_TX_GAS,
  TX_GAS_CAP,
  WEB_DIR,
  args,
  describeSigner,
  fail,
  printSimulation,
  readJson,
  sendSteps,
  sepoliaPublic,
  signerFromEnv,
  simulateSteps,
} from "./ens-lib";
import { exactResolver, stepMulticall } from "./ens-steps";

async function main() {
  const a = args({
    name: { type: "string" },
    config: { type: "string" },
    public: { type: "string", default: path.join(WEB_DIR, "agent-public.json") },
    consent: { type: "string", default: path.join(WEB_DIR, "agent-consent.json") },
    "force-delegated": { type: "boolean", default: false },
  });
  if (a.help || !a.name || !a.config) {
    console.log(
      "usage: tsx scripts/ens-records.ts --name <agent name> --config ens.config.json [--public agent-public.json] [--consent agent-consent.json] [--force-delegated] [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  const dryRun = a["dry-run"]!;
  const name = normalize(a.name);
  const cfg = ensConfigSchema.parse(readJson(a.config));
  if (cfgAgentName(cfg) !== name)
    console.log(`  warning: config describes ${cfgAgentName(cfg)}, writing ${name}`);
  const client = sepoliaPublic();
  const signer = signerFromEnv("ENS_OWNER_PRIVATE_KEY", dryRun);
  const owner = signer.account.address;
  console.log(`Records for ${name}${dryRun ? " [dry run: nothing is sent]" : ""}`);
  console.log(`  ${describeSigner("owner", "ENS_OWNER_PRIVATE_KEY", signer)}`);

  // Agent public material
  let pub: AgentPublic;
  if (existsSync(a.public!)) {
    pub = parseAgentPublic(readJson(a.public!));
    console.log(
      `  agent ${pub.address}, ${pub.alg} key ${pub.publicKey.length} bytes (from ${a.public})`,
    );
  } else if (dryRun) {
    pub = {
      alg: "ML-DSA-65",
      publicKey: generateKey("ML-DSA-65").publicKey,
      address: privateKeyToAccount(generatePrivateKey()).address,
    };
    console.log(
      `  ${a.public} not found: using a throwaway agent address ${pub.address} and ML-DSA-65 key for the dry run`,
    );
  } else {
    fail(
      `${a.public} not found (expected { alg: "ML-DSA-65", publicKey: "<base64>", address: "0x…" })`,
    );
  }

  // ENSIP-28 consent (signed by the agent key with ens-consent)
  let consent: { expiresAt: bigint; signature: Hex } | undefined;
  if (existsSync(a.consent!)) {
    const c = agentConsentSchema.parse(readJson(a.consent!));
    if (
      c.name !== name ||
      c.account !== pub.address ||
      c.accountChainId !== 296 ||
      c.nameChainId !== SEPOLIA_CHAIN_ID
    ) {
      fail(
        `${a.consent} is for ${c.name} / ${c.account} on ${c.accountChainId}, not ${name} / ${pub.address} on 296`,
      );
    }
    const check = await verifyConsentProof({
      node: namehash(name),
      nameChainId: SEPOLIA_CHAIN_ID,
      accountChainId: 296,
      account: pub.address,
      proof: { expiresAt: BigInt(c.expiresAt), signature: c.signature },
      now: BigInt(Math.floor(Date.now() / 1000)),
    });
    if (!check.valid) fail(`${a.consent}: ${check.reason}`);
    consent = { expiresAt: BigInt(c.expiresAt), signature: c.signature };
  } else {
    console.log(
      `  ${a.consent} not found: accounts[296][<agent>] proof is skipped (run ens-consent first)`,
    );
  }
  if (!cfg.hedera.topicId || cfg.hedera.topicId === "0.0.0")
    fail("config hedera.topicId is not set (agent-log needs the HCS topic)");
  if (cfg.hedera.vault === zeroAddress) fail("config hedera.vault is the zero-address placeholder");
  if (!cfg.hedera.vault) console.log("  config hedera.vault not set: agent-vault is skipped");
  if (!cfg.erc8004.agentId)
    console.log(
      "  config erc8004.agentId not set: ENSIP-25 agent-registration and agent-registry are skipped",
    );

  const desired = agentRecords({
    agentAddress: pub.address,
    context: cfg.agentContext,
    webEndpoint: cfg.siteUrl,
    mcpEndpoint: cfg.mcpEndpoint,
    log: { network: cfg.hedera.network, topicId: cfg.hedera.topicId },
    vault: cfg.hedera.vault,
    registration: cfg.erc8004.agentId
      ? { registry7930: HEDERA_REGISTRY_7930, agentId: cfg.erc8004.agentId }
      : undefined,
    consent,
    payment: [{ chainId: 296 }, ...cfg.paymentTokens.map((token) => ({ chainId: 296, token }))],
    pqKey: { alg: pub.alg, publicKey: pub.publicKey },
  });

  // Resolver of the agent name itself.
  const resolver = await exactResolver(client, name);
  if (!resolver)
    fail(
      `${name} has no resolver of its own. Run ens-fleet first (scripts/ens-simulate.ts simulates the whole chain without state).`,
    );
  console.log(`  resolver ${resolver}`);

  // Diff against current values.
  const changed: RecordSpec[] = [];
  for (const r of desired) {
    const cur = await readRecordDirect(
      client,
      resolver,
      name,
      r.kind === "addr" ? { kind: "addr", coinType: r.coinType } : { kind: r.kind, key: r.key },
    );
    // Text compares exactly; addr/data are hex and compare case-insensitively.
    const same = r.kind === "text" ? cur === r.value : cur.toLowerCase() === r.value.toLowerCase();
    if (
      !same &&
      r.kind === "text" &&
      DELEGATED_TEXT_KEYS.includes(r.key) &&
      cur !== "" &&
      !a["force-delegated"]
    ) {
      console.log(
        `  keep    ${recordLabel(r)}: left as written by the agent (--force-delegated to overwrite)`,
      );
      continue;
    }
    console.log(`  ${same ? "same   " : "change "} ${recordLabel(r)}`);
    if (!same) changed.push(r);
  }
  if (changed.length === 0) {
    console.log("  nothing to do.");
    return;
  }

  // Gas per record, then batches.
  const single = changed.map((r) => stepMulticall(owner, resolver, name, [r], recordLabel(r)));
  const pass1 = await simulateSteps(client, single);
  const bad = pass1.results.find((r) => !r.ok);
  if (bad) {
    await printSimulation(client, pass1.results);
    fail(`${bad.step.label} would revert: ${bad.error}`);
  }
  const batches = splitByGas(changed.length, (i) => pass1.results[i].gasUsed, SAFE_TX_GAS);
  for (const b of batches) {
    const g = b.reduce((s, i) => s + pass1.results[i].gasUsed, BigInt(0));
    if (g > TX_GAS_CAP)
      fail(`a single record needs ${g} gas, over the per-transaction cap ${TX_GAS_CAP}`);
  }
  const steps = batches.map((b, k) =>
    stepMulticall(
      owner,
      resolver,
      name,
      b.map((i) => changed[i]),
      `multicall ${k + 1}/${batches.length}: ${b.map((i) => recordLabel(changed[i])).join(", ")}`,
    ),
  );

  if (dryRun) {
    console.log("\nPlan (simulated in order with eth_simulateV1):");
    const { results } = await simulateSteps(client, steps);
    if (!(await printSimulation(client, results))) process.exit(1);
    return;
  }
  console.log("\nSending:");
  await sendSteps(client, sepolia, signer.account, steps);
  console.log(`\nDone. Check with: pnpm tsx scripts/ens-show.ts --name ${name}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
