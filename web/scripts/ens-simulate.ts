/**
 * End-to-end dry run of the whole ENS setup on Sepolia, with nothing sent.
 *
 * Uses eth_simulateV1 (one simulated block per transaction, chain time advanced past the 60 s commit
 * age) with random throwaway owner and agent keys, then reads every record back through the Universal
 * Resolver in a final simulated block and decodes it with the same code the web app uses.
 *
 *   pnpm tsx scripts/ens-simulate.ts [--label <free .eth label>] [--agent <sublabel>]
 */
import {
  decodeFunctionResult,
  encodeFunctionData,
  namehash,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { normalize } from "viem/ens";
import {
  AGENT_REGISTRY_HINT_RECORD,
  agentRecords,
  ethLabel,
  keyResource,
  recordLabel,
  splitByGas,
  type RecordSpec,
} from "../src/lib/ens/build";
import {
  ENS_SEPOLIA,
  RESOLVER_ROLES,
  SEPOLIA_CHAIN_ID,
  ethRegistrarAbi,
  permissionedResolverAbi,
  resolverProfileAbi,
  universalResolverAbi,
} from "../src/lib/ens/contracts";
import {
  decodeAccountProof,
  decodeAccounts,
  decodePqKey,
  verifyConsentProof,
} from "../src/lib/ens/decode";
import { HEDERA_REGISTRY_7930 } from "../src/lib/ens/erc8004";
import {
  AGENT_CONTEXT_RECORD,
  PAYMENT_PREFERENCE_RECORD,
  PQ_KEY_RECORD,
  accountProofKey,
  accountsKey,
  agentEndpointKey,
  agentRegistrationKey,
  consentTypedData,
  decodePaymentPreference,
  dnsEncodeName,
  evmCoinType,
} from "../src/lib/ensip";
import { generateKey } from "../src/lib/pq";
import {
  SAFE_TX_GAS,
  TX_GAS_CAP,
  args,
  printSimulation,
  sepoliaPublic,
  simulateSteps,
  type Step,
} from "./ens-lib";
import {
  YEAR,
  agentResolverSalt,
  labelId,
  makeCommitment,
  ownerResolverSalt,
  parentRegistrySalt,
  predictProxy,
  proxyLogic,
  stepApproveUsdc,
  stepCommit,
  stepDeployResolver,
  stepDeployUserRegistry,
  stepGrantTextSetter,
  stepMintUsdc,
  stepMulticall,
  stepRegister,
  stepRegisterSubname,
  stepSetData,
  stepSetParent,
  stepSetSubregistry,
  stepSetText,
} from "./ens-steps";

const HEDERA_TEST_USDC = "0x0000000000000000000000000000000000001549";

async function main() {
  const a = args({ label: { type: "string" }, agent: { type: "string", default: "agent" } });
  if (a.help) {
    console.log("usage: tsx scripts/ens-simulate.ts [--label <free label>] [--agent <sublabel>]");
    return;
  }
  const client = sepoliaPublic();
  const owner = privateKeyToAccount(generatePrivateKey());
  const agent = privateKeyToAccount(generatePrivateKey());
  const label = ethLabel(a.label ?? `lattice-sim-${Math.random().toString(36).slice(2, 8)}`);
  const sublabel = normalize(a.agent!);
  const parent = `${label}.eth`;
  const agentName = `${sublabel}.${parent}`;
  console.log(`Simulating the full ENS setup for ${agentName}`);
  console.log(`  owner (throwaway): ${owner.address}\n  agent (throwaway): ${agent.address}`);

  const available = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "isAvailable",
    args: [label],
  });
  if (!available) throw new Error(`${parent} is taken; pass another --label`);
  const duration = BigInt(YEAR);
  const [base, premium] = await client.readContract({
    address: ENS_SEPOLIA.ethRegistrar,
    abi: ethRegistrarAbi,
    functionName: "getRegisterPrice",
    args: [label, duration, ENS_SEPOLIA.mockUsdc],
  });
  const price = base + premium;
  const minAge = Number(
    await client.readContract({
      address: ENS_SEPOLIA.ethRegistrar,
      abi: ethRegistrarAbi,
      functionName: "MIN_COMMITMENT_AGE",
    }),
  );
  console.log(
    `  price for 1 year: ${price} MockUSDC units (${Number(price) / 1e6} USDC); commit age ${minAge} s`,
  );

  const logic = await proxyLogic(client);
  const ownerResolver = await predictProxy(
    client,
    owner.address,
    ownerResolverSalt(owner.address, 0),
    logic,
  );
  const registry = await predictProxy(client, owner.address, parentRegistrySalt(parent, 0), logic);
  const agentResolver = await predictProxy(
    client,
    owner.address,
    agentResolverSalt(owner.address, agentName),
    logic,
  );
  console.log(
    `  predicted owner resolver ${ownerResolver}\n  predicted user registry ${registry}\n  predicted agent resolver ${agentResolver}`,
  );

  const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const reg = { label, owner: owner.address, secret, resolver: ownerResolver, duration };
  const commitment = await makeCommitment(client, reg);

  // Agent material: fresh ML-DSA-65 key and an ENSIP-28 consent signed by the agent key.
  const pq = generateKey("ML-DSA-65");
  const latest = await client.getBlock({ blockTag: "latest" });
  const expiresAt = latest.timestamp + BigInt(YEAR);
  const node = namehash(agentName);
  const signature = await agent.signTypedData(
    consentTypedData({
      node,
      nameChainId: SEPOLIA_CHAIN_ID,
      accountChainId: 296,
      account: agent.address,
      expiresAt,
    }),
  );
  const agentId = "317"; // stand-in for the id erc8004-register prints
  const records = agentRecords({
    agentAddress: agent.address,
    context: "Lattice treasury agent (simulation).",
    webEndpoint: "https://lattice.example/",
    log: { network: "testnet", topicId: "0.0.123456" },
    registration: { registry7930: HEDERA_REGISTRY_7930, agentId },
    consent: { expiresAt, signature },
    payment: [{ chainId: 296 }, { chainId: 296, token: HEDERA_TEST_USDC }],
    pqKey: { alg: "ML-DSA-65", publicKey: pq.publicKey },
  });

  const setup: Step[] = [
    stepMintUsdc(owner.address, price),
    stepApproveUsdc(owner.address, price),
    stepDeployResolver(
      owner.address,
      ownerResolverSalt(owner.address, 0),
      "VerifiableFactory.deployProxy(owner PermissionedResolver)",
    ),
    stepCommit(owner.address, commitment),
    stepRegister(reg, minAge + 15),
    stepDeployUserRegistry(
      owner.address,
      parentRegistrySalt(parent, 0),
      "VerifiableFactory.deployProxy(UserRegistry)",
    ),
    stepSetSubregistry(owner.address, labelId(label), registry),
    stepSetParent(owner.address, registry, label),
    stepDeployResolver(
      owner.address,
      agentResolverSalt(owner.address, agentName),
      "VerifiableFactory.deployProxy(agent PermissionedResolver)",
    ),
    stepRegisterSubname(
      owner.address,
      registry,
      sublabel,
      agentResolver,
      latest.timestamp + duration,
    ),
  ];

  // Pass 1: one transaction per record to measure each record's gas, then split like ens-records does.
  const single = records.map((r) =>
    stepMulticall(owner.address, agentResolver, agentName, [r], recordLabel(r)),
  );
  const pass1 = await simulateSteps(client, [...setup, ...single]);
  const failed1 = pass1.results.find((r) => !r.ok);
  if (failed1) throw new Error(`pass 1 failed at ${failed1.step.label}: ${failed1.error}`);
  const perRecord = pass1.results.slice(setup.length).map((r) => r.gasUsed);
  console.log("\nGas per record (each in its own multicall):");
  for (const [i, r] of records.entries())
    console.log(`  ${recordLabel(r)}: ${perRecord[i].toLocaleString("en-US")}`);
  const batches = splitByGas(records.length, (i) => perRecord[i], SAFE_TX_GAS);
  const recordSteps = batches.map((b, k) =>
    stepMulticall(
      owner.address,
      agentResolver,
      agentName,
      b.map((i) => records[i]),
      `resolver.multicall batch ${k + 1}/${batches.length} (${b.length} records)`,
    ),
  );

  const after: Step[] = [
    stepGrantTextSetter(owner.address, agentResolver, AGENT_CONTEXT_RECORD, agent.address),
    stepGrantTextSetter(owner.address, agentResolver, agentEndpointKey("web"), agent.address),
    stepSetText(
      agent.address,
      agentResolver,
      agentName,
      AGENT_CONTEXT_RECORD,
      "Updated by the agent itself.",
    ),
    stepSetData(agent.address, agentResolver, agentName, PQ_KEY_RECORD("ML-DSA-65"), "0xdead"),
    stepSetText(
      agent.address,
      agentResolver,
      agentName,
      agentEndpointKey("mcp"),
      "https://evil.example/",
    ),
  ];
  const steps = [...setup, ...recordSteps, ...after];
  const EXPECT_FAIL = new Set([steps.length - 2, steps.length - 1]);

  // Read-backs through the Universal Resolver, as any client would.
  const dns = dnsEncodeName(agentName);
  const ur = (data: Hex) => ({
    to: ENS_SEPOLIA.universalResolver as Address,
    data: encodeFunctionData({
      abi: universalResolverAbi,
      functionName: "resolve",
      args: [dns, data],
    }),
  });
  const text = (key: string) =>
    ur(encodeFunctionData({ abi: resolverProfileAbi, functionName: "text", args: [node, key] }));
  const data = (key: string) =>
    ur(encodeFunctionData({ abi: resolverProfileAbi, functionName: "data", args: [node, key] }));
  const addr = (coinType: bigint) =>
    ur(
      encodeFunctionData({ abi: resolverProfileAbi, functionName: "addr", args: [node, coinType] }),
    );
  const regKey = agentRegistrationKey(HEDERA_REGISTRY_7930, agentId);
  const reads = [
    {
      what: "findResolver",
      call: {
        to: ENS_SEPOLIA.universalResolver as Address,
        data: encodeFunctionData({
          abi: universalResolverAbi,
          functionName: "findResolver",
          args: [dns],
        }),
      },
    },
    { what: "addr 60", call: addr(BigInt(60)) },
    { what: "addr hedera", call: addr(evmCoinType(296)) },
    { what: AGENT_CONTEXT_RECORD, call: text(AGENT_CONTEXT_RECORD) },
    { what: agentEndpointKey("web"), call: text(agentEndpointKey("web")) },
    { what: "agent-log", call: text("agent-log") },
    { what: AGENT_REGISTRY_HINT_RECORD, call: text(AGENT_REGISTRY_HINT_RECORD) },
    { what: regKey, call: text(regKey) },
    { what: accountsKey(296), call: data(accountsKey(296)) },
    { what: accountProofKey(296, agent.address), call: data(accountProofKey(296, agent.address)) },
    { what: PAYMENT_PREFERENCE_RECORD, call: data(PAYMENT_PREFERENCE_RECORD) },
    { what: PQ_KEY_RECORD("ML-DSA-65"), call: data(PQ_KEY_RECORD("ML-DSA-65")) },
    {
      what: "parent addr (unset)",
      call: {
        to: ENS_SEPOLIA.universalResolver as Address,
        data: encodeFunctionData({
          abi: universalResolverAbi,
          functionName: "resolve",
          args: [
            dnsEncodeName(parent),
            encodeFunctionData({
              abi: resolverProfileAbi,
              functionName: "addr",
              args: [namehash(parent), BigInt(60)],
            }),
          ],
        }),
      },
    },
    {
      what: "agent hasRoles(SET_DATA, pq-key)",
      call: {
        to: agentResolver,
        data: encodeFunctionData({
          abi: permissionedResolverAbi,
          functionName: "hasRoles",
          args: [keyResource(PQ_KEY_RECORD("ML-DSA-65")), RESOLVER_ROLES.SET_DATA, agent.address],
        }),
      },
    },
    {
      what: "agent hasRoles(SET_TEXT, agent-context)",
      call: {
        to: agentResolver,
        data: encodeFunctionData({
          abi: permissionedResolverAbi,
          functionName: "hasRoles",
          args: [keyResource(AGENT_CONTEXT_RECORD), RESOLVER_ROLES.SET_TEXT, agent.address],
        }),
      },
    },
  ];
  const { results, extra } = await simulateSteps(
    client,
    steps,
    reads.map((r) => r.call),
  );

  console.log("\nTransactions (simulated in order):");
  await printSimulation(client, results);
  let ok = true;
  for (const [i, r] of results.entries()) {
    const expectFail = EXPECT_FAIL.has(i);
    if (r.ok === expectFail) {
      ok = false;
      console.log(`  UNEXPECTED: step ${i + 1} ${r.ok ? "succeeded" : "failed"}`);
    }
  }
  console.log(`  agent overwriting pq-key refused with: ${results[steps.length - 2].error}`);
  console.log(
    `  agent writing a key it was not granted refused with: ${results[steps.length - 1].error}`,
  );
  for (const r of results)
    if (r.gasUsed > TX_GAS_CAP) {
      ok = false;
      console.log(`  FAIL ${r.step.label} uses more than the per-transaction cap ${TX_GAS_CAP}`);
    }

  // Decode the read-backs.
  console.log("\nRead back through the Universal Resolver (final simulated block):");
  const urResult = (i: number): Hex => {
    if (!extra[i].ok) throw new Error(`${reads[i].what}: ${extra[i].error}`);
    return decodeFunctionResult({
      abi: universalResolverAbi,
      functionName: "resolve",
      data: extra[i].data,
    })[0];
  };
  const asText = (i: number) =>
    decodeFunctionResult({ abi: resolverProfileAbi, functionName: "text", data: urResult(i) });
  const asBytes = (i: number) =>
    decodeFunctionResult({ abi: resolverProfileAbi, functionName: "data", data: urResult(i) });
  const check = (label: string, cond: boolean, shown: string) => {
    ok &&= cond;
    console.log(`  ${cond ? "ok  " : "FAIL"} ${label}: ${shown}`);
  };
  const [foundResolver, , offset] = decodeFunctionResult({
    abi: universalResolverAbi,
    functionName: "findResolver",
    data: extra[0].data,
  });
  check(
    "resolver (own, offset 0)",
    foundResolver.toLowerCase() === agentResolver.toLowerCase() && offset === BigInt(0),
    `${foundResolver} offset ${offset}`,
  );
  const a60 = asBytes(1);
  check("addr 60", a60.toLowerCase() === agent.address.toLowerCase(), a60);
  const aH = asBytes(2);
  check(
    `addr ${evmCoinType(296)} (Hedera testnet)`,
    aH.toLowerCase() === agent.address.toLowerCase(),
    aH,
  );
  check(
    AGENT_CONTEXT_RECORD,
    asText(3) === "Updated by the agent itself.",
    JSON.stringify(asText(3)),
  );
  check(agentEndpointKey("web"), asText(4) === "https://lattice.example/", asText(4));
  check("agent-log", asText(5) === "hedera:testnet:0.0.123456", asText(5));
  check(AGENT_REGISTRY_HINT_RECORD, asText(6) === `${HEDERA_REGISTRY_7930}:${agentId}`, asText(6));
  check(regKey, asText(7) === "1", asText(7));
  const listed = decodeAccounts(asBytes(8));
  check(accountsKey(296), listed.length === 1 && listed[0] === agent.address, listed.join(","));
  const proof = decodeAccountProof(asBytes(9));
  const consent = await verifyConsentProof({
    node,
    nameChainId: SEPOLIA_CHAIN_ID,
    accountChainId: 296,
    account: agent.address,
    proof,
    now: latest.timestamp,
  });
  check(
    "ENSIP-28 consent",
    consent.valid,
    consent.valid ? `signer ${consent.signer}, expires ${consent.expiresAt}` : consent.reason,
  );
  const pay = decodePaymentPreference(asBytes(10));
  check(
    PAYMENT_PREFERENCE_RECORD,
    pay.length === 2 && pay[0].token === undefined && pay[1].token === HEDERA_TEST_USDC,
    JSON.stringify(pay),
  );
  const key = decodePqKey("ML-DSA-65", asBytes(11));
  check(
    PQ_KEY_RECORD("ML-DSA-65"),
    !!key && Buffer.from(key.publicKey).equals(Buffer.from(pq.publicKey)),
    `${key?.publicKey.length} bytes, unchanged`,
  );
  const parentAddr = asBytes(12);
  check("parent name resolves via its own resolver (no addr set)", parentAddr === "0x", parentAddr);
  const roleOf = (i: number) =>
    decodeFunctionResult({
      abi: permissionedResolverAbi,
      functionName: "hasRoles",
      data: extra[i].data,
    });
  check("agent lacks SET_DATA on pq-key", roleOf(13) === false, String(roleOf(13)));
  check("agent holds SET_TEXT on agent-context", roleOf(14) === true, String(roleOf(14)));

  console.log(`\nRecords written: ${records.map((r: RecordSpec) => recordLabel(r)).join("; ")}`);
  console.log(ok ? "\nSIMULATION PASSED" : "\nSIMULATION FAILED");
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
