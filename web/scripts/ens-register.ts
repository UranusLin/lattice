/**
 * Register `<label>.eth` on Sepolia ENSv2 with MockUSDC, pointing at the owner's own Permissioned Resolver.
 *
 *   pnpm tsx scripts/ens-register.ts --label <label> [--years 1] [--dry-run]
 *
 * Env: ENS_OWNER_PRIVATE_KEY, SEPOLIA_RPC_URL (optional). Idempotent: every step reads chain state
 * first (name owner, USDC balance and allowance, resolver code, pending commitment) and is skipped when
 * already done. --dry-run simulates the remaining steps with eth_simulateV1 (time advanced past the
 * commit age) and sends nothing.
 */
import { formatUnits, parseEventLogs } from "viem";
import { sepolia } from "viem/chains";
import { ethLabel } from "../src/lib/ens/build";
import {
  ENS_SEPOLIA,
  ethRegistrarAbi,
  ethRegistryAbi,
  mockUsdcAbi,
} from "../src/lib/ens/contracts";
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
  waitForChainTime,
  type Step,
} from "./ens-lib";
import {
  YEAR,
  commitSecret,
  makeCommitment,
  ownerResolverSalt,
  predictProxy,
  proxyLogic,
  stepApproveUsdc,
  stepCommit,
  stepDeployResolver,
  stepMintUsdc,
  stepRegister,
} from "./ens-steps";

const MARGIN_S = 15;

async function main() {
  const a = args({
    label: { type: "string" },
    years: { type: "string", default: "1" },
    "resolver-version": { type: "string", default: "0" },
  });
  if (a.help || !a.label) {
    console.log(
      "usage: tsx scripts/ens-register.ts --label <label> [--years 1] [--resolver-version 0] [--dry-run]",
    );
    process.exit(a.help ? 0 : 1);
  }
  const dryRun = a["dry-run"]!;
  const label = ethLabel(a.label);
  const years = Number(a.years);
  if (!Number.isInteger(years) || years < 1) fail("--years must be a positive integer");
  const duration = BigInt(years * YEAR);
  const client = sepoliaPublic();
  const signer = signerFromEnv("ENS_OWNER_PRIVATE_KEY", dryRun);
  const owner = signer.account.address;
  console.log(`${label}.eth, ${years} year(s)${dryRun ? " [dry run: nothing is sent]" : ""}`);
  console.log(`  ${describeSigner("owner", "ENS_OWNER_PRIVATE_KEY", signer)}`);
  console.log(`  ETH balance ${formatUnits(await client.getBalance({ address: owner }), 18)}`);

  // 1. Name state
  const available = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "isAvailable",
    args: [label],
  });
  if (!available) {
    const tokenId = await client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "findTokenId",
      args: [label],
    });
    const holder = await client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "latestOwnerOf",
      args: [tokenId],
    });
    const resolver = await client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getResolver",
      args: [label],
    });
    const expiry = await client.readContract({
      address: ENS_SEPOLIA.ethRegistry,
      abi: ethRegistryAbi,
      functionName: "getExpiry",
      args: [tokenId],
    });
    if (holder.toLowerCase() === owner.toLowerCase()) {
      console.log(
        `  already registered to the owner: token ${tokenId}, resolver ${resolver}, expires ${new Date(Number(expiry) * 1000).toISOString()}`,
      );
      console.log("  nothing to do.");
      return;
    }
    fail(`${label}.eth is not available (held by ${holder})`);
  }

  // 2. Price, balance, allowance
  const [base, premium] = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "getRegisterPrice",
    args: [label, duration, ENS_SEPOLIA.mockUsdc],
  });
  const price = base + premium;
  const [balance, allowance, minAge, maxAge] = await Promise.all([
    client.readContract({
      address: ENS_SEPOLIA.mockUsdc,
      abi: mockUsdcAbi,
      functionName: "balanceOf",
      args: [owner],
    }),
    client.readContract({
      address: ENS_SEPOLIA.mockUsdc,
      abi: mockUsdcAbi,
      functionName: "allowance",
      args: [owner, ENS_SEPOLIA.ethRegistrar],
    }),
    client.readContract({
      address: ENS_SEPOLIA.ethRegistrar,
      abi: ethRegistrarAbi,
      functionName: "MIN_COMMITMENT_AGE",
    }),
    client.readContract({
      address: ENS_SEPOLIA.ethRegistrar,
      abi: ethRegistrarAbi,
      functionName: "MAX_COMMITMENT_AGE",
    }),
  ]);
  console.log(
    `  price ${formatUnits(price, 6)} MockUSDC (base ${base}, premium ${premium}); balance ${formatUnits(balance, 6)}; allowance ${formatUnits(allowance, 6)}`,
  );

  // 3. Owner resolver (predicted, deployed?)
  const salt = ownerResolverSalt(owner, Number(a["resolver-version"]));
  const resolver = await predictProxy(client, owner, salt, await proxyLogic(client));
  const resolverDeployed = await ensureCode(client, resolver);
  console.log(
    `  owner resolver ${resolver} (${resolverDeployed ? "deployed" : "not deployed yet"})`,
  );

  // 4. Commitment
  const secret = await commitSecret(
    (m) => signer.account.signMessage!({ message: m }),
    label,
    owner,
  );
  const reg = { label, owner, secret, resolver, duration };
  const commitment = await makeCommitment(client, reg);
  const committedAt = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "commitmentAt",
    args: [commitment],
  });
  const now = (await client.getBlock({ blockTag: "latest" })).timestamp;
  const commitLive = committedAt !== BigInt(0) && now < committedAt + maxAge;
  console.log(
    `  commitment ${commitment}: ${commitLive ? `committed at ${committedAt}` : "not committed"}`,
  );

  const pre: Step[] = [];
  if (balance < price) pre.push(stepMintUsdc(owner, price - balance));
  if (allowance < price) pre.push(stepApproveUsdc(owner, price));
  if (!resolverDeployed)
    pre.push(
      stepDeployResolver(owner, salt, "VerifiableFactory.deployProxy(owner PermissionedResolver)"),
    );
  if (!commitLive) pre.push(stepCommit(owner, commitment));
  const wait = commitLive
    ? Math.max(0, Number(committedAt + minAge - now)) + MARGIN_S
    : Number(minAge) + MARGIN_S;
  const registerStep = stepRegister(reg, wait);

  if (dryRun) {
    console.log("\nPlan (simulated in order with eth_simulateV1):");
    const { results } = await simulateSteps(client, [...pre, registerStep]);
    const ok = await printSimulation(client, results);
    if (!ok) process.exit(1);
    return;
  }

  console.log("\nSending:");
  await sendSteps(client, sepolia, signer.account, pre);
  const t0 = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "commitmentAt",
    args: [commitment],
  });
  if (t0 === BigInt(0)) fail("commitment not found after commit");
  await waitForChainTime(client, t0 + minAge + BigInt(MARGIN_S));
  const [receipt] = await sendSteps(client, sepolia, signer.account, [
    { ...registerStep, waitBefore: undefined },
  ]);
  const [ev] = parseEventLogs({
    abi: ethRegistrarAbi,
    eventName: "NameRegistered",
    logs: receipt.logs,
  });
  console.log(`\nRegistered ${label}.eth: token ${ev?.args.tokenId}, resolver ${resolver}`);
  console.log(`  https://sepolia.app.ens.domains/${label}.eth`);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
