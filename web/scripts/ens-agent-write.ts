/**
 * The agent writing to its own ENS name: one allowed write and one refused write.
 *
 *   pnpm tsx scripts/ens-agent-write.ts --name <agent name> --context "<text>" [--dry-run]
 *     Signed with AGENT_ECDSA_PRIVATE_KEY (needs a little Sepolia ETH). Updates text `agent-context`,
 *     which ens-delegate granted to the agent. Skipped if the value is already current.
 *
 *   pnpm tsx scripts/ens-agent-write.ts --name <agent name> --try-overwrite-key [--agent-address 0x…]
 *     SIMULATES only (never sends) setData(name, "pq-key[ml-dsa-65]", …) from the agent and prints the
 *     revert error, expected EACUnauthorizedAccountRoles: the key record stays owner-only. Works on any
 *     ENSv2 name with a Permissioned Resolver. The sender is the agent key's address, or
 *     --agent-address, or a throwaway address.
 */
import { getAddress, isAddress, type Address } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { keyResource } from "../src/lib/ens/build";
import { RESOLVER_ROLES, permissionedResolverAbi } from "../src/lib/ens/contracts";
import { readRecordDirect } from "../src/lib/ens/read";
import { AGENT_CONTEXT_RECORD, PQ_KEY_RECORD } from "../src/lib/ensip";
import {
  args,
  describeSigner,
  fail,
  loadEnv,
  printSimulation,
  sendSteps,
  sepoliaPublic,
  signerFromEnv,
  simulateSteps,
} from "./ens-lib";
import { exactResolver, stepSetData, stepSetText } from "./ens-steps";

async function main() {
  const a = args({
    name: { type: "string" },
    context: { type: "string" },
    "try-overwrite-key": { type: "boolean", default: false },
    "agent-address": { type: "string" },
  });
  if (
    a.help ||
    !a.name ||
    (!a.context && !a["try-overwrite-key"]) ||
    (a.context && a["try-overwrite-key"])
  ) {
    console.log(
      'usage: tsx scripts/ens-agent-write.ts --name <agent name> (--context "<text>" | --try-overwrite-key [--agent-address 0x…]) [--dry-run]',
    );
    process.exit(a.help ? 0 : 1);
  }
  const name = normalize(a.name);
  const client = sepoliaPublic();
  const resolver = await exactResolver(client, name);
  if (!resolver) fail(`${name} has no resolver of its own`);

  if (a["try-overwrite-key"]) {
    loadEnv();
    let from: Address;
    let who: string;
    if (a["agent-address"]) {
      if (!isAddress(a["agent-address"], { strict: false }))
        fail("--agent-address is not an address");
      from = getAddress(a["agent-address"]);
      who = "from --agent-address";
    } else {
      const s = signerFromEnv("AGENT_ECDSA_PRIVATE_KEY", true);
      from = s.account.address;
      who = s.throwaway
        ? "throwaway address: AGENT_ECDSA_PRIVATE_KEY not set"
        : "from AGENT_ECDSA_PRIVATE_KEY";
    }
    const key = PQ_KEY_RECORD("ML-DSA-65");
    console.log(`Simulating (not sending) setData("${key}") on ${name} from ${from} (${who})`);
    console.log(`  resolver ${resolver}`);
    const has = await client.readContract({
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "hasRoles",
      args: [keyResource(key), RESOLVER_ROLES.SET_DATA, from],
    });
    console.log(`  hasRoles(keccak256("${key}"), ROLE_SET_DATA, sender) = ${has}`);
    const fake = `0x${"00".repeat(1952)}` as const;
    const { results } = await simulateSteps(client, [stepSetData(from, resolver, name, key, fake)]);
    const r = results[0];
    if (r.ok) {
      console.log("  UNEXPECTED: the write would succeed. The key record is not protected.");
      process.exit(1);
    }
    console.log(`  refused: ${r.error}`);
    console.log(
      `  (resource = keccak256("${key}") = ${keyResource(key)}, role ${RESOLVER_ROLES.SET_DATA} = ROLE_SET_DATA)`,
    );
    return;
  }

  const dryRun = a["dry-run"]!;
  const signer = signerFromEnv("AGENT_ECDSA_PRIVATE_KEY", dryRun);
  const agent = signer.account.address;
  console.log(
    `Agent updates ${AGENT_CONTEXT_RECORD} on ${name}${dryRun ? " [dry run: nothing is sent]" : ""}`,
  );
  console.log(`  ${describeSigner("agent", "AGENT_ECDSA_PRIVATE_KEY", signer)}`);
  console.log(`  resolver ${resolver}`);
  const current = await readRecordDirect(client, resolver, name, {
    kind: "text",
    key: AGENT_CONTEXT_RECORD,
  });
  if (current === a.context) {
    console.log("  already current; nothing to do.");
    return;
  }
  const step = stepSetText(agent, resolver, name, AGENT_CONTEXT_RECORD, a.context!);
  if (dryRun) {
    console.log("\nPlan (simulated with eth_simulateV1):");
    const { results } = await simulateSteps(client, [step]);
    if (!(await printSimulation(client, results))) process.exit(1);
    return;
  }
  console.log("\nSending:");
  await sendSteps(client, sepolia, signer.account, [step]);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
