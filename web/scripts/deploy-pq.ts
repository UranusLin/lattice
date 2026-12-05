/**
 * Deploys the shared post-quantum verification stack on Hedera testnet (state: web/deployments/hedera-testnet.json):
 *   1. Keccak-f[1600] helper (raw runtime contracts/lib/ETHDILITHIUM/test/f1600_170.hex), code hash checked;
 *   2. ZKNOX verifier for PQ_LEVEL (ML-DSA-65 -> ZKNOX_dilithium65, ML-DSA-44 -> ZKNOX_dilithium);
 *   3. MlDsaVerifierAdapter over that verifier.
 * Each step is skipped if the state file already has an address with code. After each deploy the on-chain runtime
 * size is compared with the artifact.
 *
 *   pnpm tsx scripts/deploy-pq.ts [--dry-run]
 * Env: DEPLOYER_PRIVATE_KEY (not needed for --dry-run), HEDERA_RPC_URL (optional), PQ_LEVEL (optional).
 */
import { encodeDeployData, keccak256, type Address, type Hex } from "viem";
import {
  F1600_CODEHASH,
  artifact,
  assertCodeSize,
  codeSize,
  f1600Initcode,
  gasPrice,
  loadEnv,
  parseArgs,
  publicClient,
  readState,
  recordTo,
  send,
  walletFor,
  weibarsToHbar,
  writeState,
  type Clients,
  type State,
} from "./lib/hedera";
import { pqLevel } from "./lib/owner-key";

loadEnv();
const dryRun = parseArgs().flags.has("dry-run");
const alg = pqLevel();
const pub = publicClient();
const { wallet, account } = walletFor("DEPLOYER_PRIVATE_KEY", dryRun);
const state = readState();
if (state.pq?.alg && state.pq.alg !== alg) {
  throw new Error(
    `state has a ${state.pq.alg} stack; PQ_LEVEL is ${alg}. Use a fresh state file to switch levels.`,
  );
}
const pq: NonNullable<State["pq"]> = { ...state.pq, alg };
state.pq = pq;

const verifierArt =
  alg === "ML-DSA-65"
    ? artifact("ZKNOX_dilithium65.sol", "ZKNOX_dilithium65")
    : artifact("ZKNOX_dilithium.sol", "ZKNOX_dilithium");
const adapterArt = artifact("MlDsaVerifierAdapter.sol", "MlDsaVerifierAdapter");
const helper = f1600Initcode();

async function has(addr: Address | undefined): Promise<boolean> {
  return addr !== undefined && (await codeSize(pub, addr)) > 0;
}

async function main(): Promise<void> {
  const price = await gasPrice(pub);
  console.log(
    `Hedera testnet, ${alg}, gas price ${price / 10n ** 10n} tinybars/gas${dryRun ? ", DRY RUN" : ""}`,
  );

  if (dryRun) {
    // Estimates through the relay (served by the mirror node). The verifier's constructor reverts unless the helper
    // exists on chain with the right code hash, so its estimate only works once step 1 is done.
    const rows: [string, Hex][] = [
      [`F1600 helper (${(helper.initcode.length - 2) / 2} B initcode)`, helper.initcode],
      [
        `${alg} verifier (${(verifierArt.bytecode.length - 2) / 2} B initcode)`,
        encodeDeployData({
          abi: verifierArt.abi,
          bytecode: verifierArt.bytecode,
          args: [pq.helper ?? "0x000000000000000000000000000000000000dEaD"],
        }),
      ],
      [
        "MlDsaVerifierAdapter",
        encodeDeployData({
          abi: adapterArt.abi,
          bytecode: adapterArt.bytecode,
          args: [pq.verifier ?? "0x000000000000000000000000000000000000dEaD"],
        }),
      ],
    ];
    for (const [label, data] of rows) {
      try {
        const g = await pub.estimateGas({ data, account: account?.address });
        console.log(`  ${label}: estimate ${g} gas = ${weibarsToHbar(g * price)} HBAR`);
      } catch (e) {
        console.log(`  ${label}: estimate failed: ${(e as Error).message.split("\n")[0]}`);
      }
    }
    return;
  }

  const c = { pub, wallet, account } as Required<Clients>;
  const rec = recordTo(state);

  // 1. helper
  if (await has(pq.helper)) console.log(`helper already at ${pq.helper}`);
  else {
    const r = await send(c, { label: "deploy F1600 helper", data: helper.initcode }, rec);
    pq.helper = r.receipt.contractAddress ?? undefined;
    writeState(state);
  }
  const helperAddr = pq.helper as Address;
  await assertCodeSize(pub, helperAddr, helper.runtimeSize, "F1600 helper");
  const code = await pub.getCode({ address: helperAddr });
  if (!code || keccak256(code) !== F1600_CODEHASH)
    throw new Error("F1600 helper code hash mismatch");

  // 2. verifier
  if (await has(pq.verifier)) console.log(`verifier already at ${pq.verifier}`);
  else {
    const data = encodeDeployData({
      abi: verifierArt.abi,
      bytecode: verifierArt.bytecode,
      args: [helperAddr],
    });
    const r = await send(c, { label: `deploy ${alg} verifier`, data }, rec);
    pq.verifier = r.receipt.contractAddress ?? undefined;
    writeState(state);
  }
  await assertCodeSize(pub, pq.verifier as Address, verifierArt.deployedSize, `${alg} verifier`);

  // 3. adapter
  if (await has(pq.adapter)) console.log(`adapter already at ${pq.adapter}`);
  else {
    const data = encodeDeployData({
      abi: adapterArt.abi,
      bytecode: adapterArt.bytecode,
      args: [pq.verifier],
    });
    const r = await send(c, { label: "deploy MlDsaVerifierAdapter", data }, rec);
    pq.adapter = r.receipt.contractAddress ?? undefined;
    writeState(state);
  }
  await assertCodeSize(pub, pq.adapter as Address, adapterArt.deployedSize, "MlDsaVerifierAdapter");

  console.log(JSON.stringify(pq, null, 2));
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
