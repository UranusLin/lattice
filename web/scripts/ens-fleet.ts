/**
 * Make `<sublabel>.<parent>` an owned subname with its own Permissioned Resolver.
 *
 *   pnpm tsx scripts/ens-fleet.ts --parent <label>.eth --agent <sublabel> --agent-address 0x… [--dry-run]
 *
 * Steps, each skipped when already done: deploy the parent's UserRegistry (VerifiableFactory, salt
 * keccak256("UserRegistry", namehash(parent), version)); attach it with ETHRegistry.setSubregistry;
 * setParent on it (canonical two-way link); deploy a dedicated Permissioned Resolver for the agent
 * subname (owner = ENS owner key, salt version = namehash(agent name), so each agent gets its own
 * instance and its own role set); mint the subname on the UserRegistry with that resolver, owner =
 * the ENS owner, registrant roles as the ETHRegistrar gives them, expiry = the parent's expiry.
 *
 * Env: ENS_OWNER_PRIVATE_KEY, SEPOLIA_RPC_URL (optional).
 */
import { getAddress, isAddress, zeroAddress } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { ethLabel } from "../src/lib/ens/build";
import { ENS_SEPOLIA, ethRegistryAbi, userRegistryAbi } from "../src/lib/ens/contracts";
import {
  args,
  describeSigner,
  ensureCode,
  fail,
  printSimulation,
  sendSteps,
  sepoliaPublic,
  signerFromEnv,
  simulateSteps,
  type Step,
} from "./ens-lib";
import {
  agentResolverSalt,
  parentRegistrySalt,
  predictProxy,
  proxyLogic,
  stepDeployResolver,
  stepDeployUserRegistry,
  stepRegisterSubname,
  stepSetParent,
  stepSetSubnameResolver,
  stepSetSubregistry,
} from "./ens-steps";

async function main() {
  const a = args({
    parent: { type: "string" },
    agent: { type: "string" },
    "agent-address": { type: "string" },
    "registry-version": { type: "string", default: "0" },
  });
  if (a.help || !a.parent || !a.agent || !a["agent-address"]) {
    console.log(
      "usage: tsx scripts/ens-fleet.ts --parent <label>.eth --agent <sublabel> --agent-address 0x… [--registry-version 0] [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  if (!isAddress(a["agent-address"], { strict: false })) fail("--agent-address is not an address");
  const agentAddress = getAddress(a["agent-address"]);
  const dryRun = a["dry-run"]!;
  const label = ethLabel(a.parent);
  const parent = `${label}.eth`;
  const sublabel = normalize(a.agent);
  if (sublabel.includes(".")) fail("--agent must be a single label");
  const agentName = `${sublabel}.${parent}`;
  const client = sepoliaPublic();
  const signer = signerFromEnv("ENS_OWNER_PRIVATE_KEY", dryRun);
  const owner = signer.account.address;
  console.log(
    `${agentName} (agent address ${agentAddress})${dryRun ? " [dry run: nothing is sent]" : ""}`,
  );
  console.log(`  ${describeSigner("owner", "ENS_OWNER_PRIVATE_KEY", signer)}`);

  // Parent on the ETHRegistry (token id looked up now; ids change on role regeneration).
  const tokenId = await client.readContract({
    address: ENS_SEPOLIA.ethRegistry,
    abi: ethRegistryAbi,
    functionName: "findTokenId",
    args: [label],
  });
  const [holder, expiry, currentSub] = await Promise.all([
    client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "latestOwnerOf",
      args: [tokenId],
    }),
    client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getExpiry",
      args: [tokenId],
    }),
    client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getSubregistry",
      args: [label],
    }),
  ]);
  if (holder === zeroAddress) {
    fail(
      `${parent} is not registered. Run ens-register first (scripts/ens-simulate.ts simulates the whole chain without state).`,
    );
  }
  if (holder.toLowerCase() !== owner.toLowerCase())
    fail(`${parent} is held by ${holder}, not by the owner ${owner}`);
  console.log(
    `  parent token ${tokenId}, expires ${new Date(Number(expiry) * 1000).toISOString()}, subregistry ${currentSub}`,
  );

  const logic = await proxyLogic(client);
  const regSalt = parentRegistrySalt(parent, Number(a["registry-version"]));
  const registry = await predictProxy(client, owner, regSalt, logic);
  const registryDeployed = await ensureCode(client, registry);
  const resSalt = agentResolverSalt(owner, agentName);
  const agentResolver = await predictProxy(client, owner, resSalt, logic);
  const resolverDeployed = await ensureCode(client, agentResolver);
  console.log(`  user registry ${registry} (${registryDeployed ? "deployed" : "not deployed"})`);
  console.log(
    `  agent resolver ${agentResolver} (${resolverDeployed ? "deployed" : "not deployed"})`,
  );

  const steps: Step[] = [];
  if (!registryDeployed)
    steps.push(
      stepDeployUserRegistry(owner, regSalt, "VerifiableFactory.deployProxy(UserRegistry)"),
    );
  if (currentSub.toLowerCase() !== registry.toLowerCase()) {
    if (currentSub !== zeroAddress)
      console.log(`  note: replacing the current subregistry ${currentSub}`);
    steps.push(stepSetSubregistry(owner, tokenId, registry));
  }
  let parentSet = false;
  let subOwner: string = zeroAddress;
  let subResolver: string = zeroAddress;
  let subToken = BigInt(0);
  if (registryDeployed) {
    const [p, l] = await client.readContract({
      address: registry,
      abi: userRegistryAbi,
      functionName: "getParent",
    });
    parentSet = p.toLowerCase() === ENS_SEPOLIA.ethRegistry && l === label;
    [subOwner, subResolver, subToken] = await Promise.all([
      client.readContract({
        address: registry,
        abi: userRegistryAbi,
        functionName: "findOwner",
        args: [sublabel],
      }),
      client.readContract({
        address: registry,
        abi: userRegistryAbi,
        functionName: "getResolver",
        args: [sublabel],
      }),
      client.readContract({
        address: registry,
        abi: userRegistryAbi,
        functionName: "findTokenId",
        args: [sublabel],
      }),
    ]);
    console.log(`  ${agentName}: owner ${subOwner}, resolver ${subResolver}`);
  }
  if (!parentSet) steps.push(stepSetParent(owner, registry, label));
  if (!resolverDeployed)
    steps.push(
      stepDeployResolver(
        owner,
        resSalt,
        "VerifiableFactory.deployProxy(agent PermissionedResolver)",
      ),
    );
  if (subOwner === zeroAddress) {
    steps.push(stepRegisterSubname(owner, registry, sublabel, agentResolver, expiry));
  } else if (subOwner.toLowerCase() !== owner.toLowerCase()) {
    fail(`${agentName} is held by ${subOwner}`);
  } else if (subResolver.toLowerCase() !== agentResolver.toLowerCase()) {
    steps.push(stepSetSubnameResolver(owner, registry, subToken, agentResolver));
  }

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
  console.log(`\n${agentName} -> resolver ${agentResolver}`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
