/**
 * Let the agent edit exactly two of its own records: text `agent-context` and `agent-endpoint[web]`.
 *
 *   pnpm tsx scripts/ens-delegate.ts --name <agent name> --agent-address 0x… [--dry-run]
 *
 * Uses PermissionedResolver.grantSetterRoles(setter, agent), where `setter` is an encoded
 * setText(name, key, value) call; only the selector and key matter, so the grant is ROLE_SET_TEXT on
 * resource keccak256(key). The resource is cross-checked with the resolver's own decodeSetter().
 * Roles are per resolver instance, which is why each agent name has its own resolver (ens-fleet).
 * Idempotent: hasRoles() is read first. Env: ENS_OWNER_PRIVATE_KEY, SEPOLIA_RPC_URL.
 */
import { getAddress, isAddress } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { keyResource, setterFor } from "../src/lib/ens/build";
import { RESOLVER_ROLES, permissionedResolverAbi } from "../src/lib/ens/contracts";
import { AGENT_CONTEXT_RECORD, PQ_KEY_RECORD, agentEndpointKey } from "../src/lib/ensip";
import {
  args,
  describeSigner,
  fail,
  printSimulation,
  sendSteps,
  sepoliaPublic,
  signerFromEnv,
  simulateSteps,
  type Step,
} from "./ens-lib";
import { exactResolver, stepGrantTextSetter } from "./ens-steps";

const AGENT_WRITABLE_TEXT_KEYS = [AGENT_CONTEXT_RECORD, agentEndpointKey("web")] as const;

async function main() {
  const a = args({ name: { type: "string" }, "agent-address": { type: "string" } });
  if (a.help || !a.name || !a["agent-address"]) {
    console.log(
      "usage: tsx scripts/ens-delegate.ts --name <agent name> --agent-address 0x… [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  if (!isAddress(a["agent-address"], { strict: false })) fail("--agent-address is not an address");
  const agent = getAddress(a["agent-address"]);
  const dryRun = a["dry-run"]!;
  const name = normalize(a.name);
  const client = sepoliaPublic();
  const signer = signerFromEnv("ENS_OWNER_PRIVATE_KEY", dryRun);
  const owner = signer.account.address;
  console.log(
    `Delegate ${AGENT_WRITABLE_TEXT_KEYS.join(", ")} on ${name} to ${agent}${dryRun ? " [dry run: nothing is sent]" : ""}`,
  );
  console.log(`  ${describeSigner("owner", "ENS_OWNER_PRIVATE_KEY", signer)}`);

  const resolver = await exactResolver(client, name);
  if (!resolver) fail(`${name} has no resolver of its own. Run ens-fleet first.`);
  console.log(`  resolver ${resolver}`);

  const steps: Step[] = [];
  for (const key of AGENT_WRITABLE_TEXT_KEYS) {
    const [, resource, roleBitmap] = await client.readContract({
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "decodeSetter",
      args: [setterFor({ kind: "text", key })],
    });
    if (resource !== keyResource(key) || roleBitmap !== RESOLVER_ROLES.SET_TEXT) {
      fail(`decodeSetter mismatch for ${key}: resource ${resource}, roles ${roleBitmap}`);
    }
    const has = await client.readContract({
      address: resolver,
      abi: permissionedResolverAbi,
      functionName: "hasRoles",
      args: [resource, RESOLVER_ROLES.SET_TEXT, agent],
    });
    console.log(
      `  ${key}: resource ${resource}; agent ${has ? "already has" : "lacks"} ROLE_SET_TEXT`,
    );
    if (!has) steps.push(stepGrantTextSetter(owner, resolver, key, agent));
  }
  const pqHas = await client.readContract({
    address: resolver,
    abi: permissionedResolverAbi,
    functionName: "hasRoles",
    args: [keyResource(PQ_KEY_RECORD("ML-DSA-65")), RESOLVER_ROLES.SET_DATA, agent],
  });
  console.log(
    `  ${PQ_KEY_RECORD("ML-DSA-65")}: agent ${pqHas ? "HAS (unexpected)" : "has no"} ROLE_SET_DATA (owner-only, as intended)`,
  );

  if (steps.length === 0) {
    console.log("  nothing to do.");
    return;
  }
  if (dryRun) {
    console.log("\nPlan (simulated in order with eth_simulateV1):");
    const { results } = await simulateSteps(client, steps);
    if (!(await printSimulation(client, results))) process.exit(1);
    return;
  }
  console.log("\nSending:");
  await sendSteps(client, sepolia, signer.account, steps);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
