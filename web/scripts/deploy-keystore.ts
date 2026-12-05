/**
 * Deploys the owner's MlDsaKeyStore from web/.secrets/owner-mldsa.json (public key only is used for the store):
 *   4. new MlDsaKeyStore(keccak256(expanded), expanded.length)
 *   5. append(chunk) for each 12,000-byte chunk (resumes after the chunks already on chain)
 *   6. seal()
 * then an on-chain self-test through the adapter with eth_call: a fresh signature over a random digest must verify,
 * a tampered one must not; prints the estimated gas of adapter.verify.
 *
 *   pnpm tsx scripts/deploy-keystore.ts [--dry-run]
 * Env: DEPLOYER_PRIVATE_KEY (not needed for --dry-run), HEDERA_RPC_URL, PQ_LEVEL.
 */
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { generateKey } from "../src/lib/pq";
import { bytesToHex, encodeDeployData, encodeFunctionData, type Address, type Hex } from "viem";
import { chunk, expandedKeyHash, expandPublicKey } from "../src/lib/mldsa-expand";
import {
  OWNER_KEY_FILE,
  artifact,
  assertCodeSize,
  codeSize,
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
} from "./lib/hedera";
import { loadOwnerKey, ownerSign, pqLevel, type OwnerKey } from "./lib/owner-key";

const CHUNK = 12_000;

async function main(): Promise<void> {
  loadEnv();
  const dryRun = parseArgs().flags.has("dry-run");
  const alg = pqLevel();
  const owner: OwnerKey =
    existsSync(OWNER_KEY_FILE) || !dryRun ? loadOwnerKey() : { alg, ...generateKey(alg) };
  if (!existsSync(OWNER_KEY_FILE))
    console.log("dry run without an owner key file: using a throwaway key");
  if (owner.alg !== alg) throw new Error(`owner key is ${owner.alg} but PQ_LEVEL is ${alg}`);
  const pub = publicClient();
  const { wallet, account } = walletFor("DEPLOYER_PRIVATE_KEY", dryRun);
  const state = readState();
  const storeArt = artifact("MlDsaKeyStore.sol", "MlDsaKeyStore");
  const adapterArt = artifact("MlDsaVerifierAdapter.sol", "MlDsaVerifierAdapter");

  const expanded = expandPublicKey(alg, owner.publicKey);
  const keyHash = expandedKeyHash(expanded);
  const parts = chunk(expanded, CHUNK);
  const price = await gasPrice(pub);
  console.log(
    `${alg} expanded key ${expanded.length} B, hash ${keyHash}, ${parts.length} chunks of <= ${CHUNK} B`,
  );

  if (state.keystore?.keyHash && state.keystore.keyHash !== keyHash) {
    throw new Error(
      `state has a key store for another key (${state.keystore.keyHash}); refusing to mix`,
    );
  }

  const deployData = encodeDeployData({
    abi: storeArt.abi,
    bytecode: storeArt.bytecode,
    args: [keyHash, expanded.length],
  });

  if (dryRun) {
    const g = await pub.estimateGas({ data: deployData, account: account?.address });
    console.log(`  MlDsaKeyStore deploy: estimate ${g} gas = ${weibarsToHbar(g * price)} HBAR`);
    console.log(
      `  appends: ${parts.map((p) => p.length).join(" + ")} B; cannot be estimated before the store exists`,
    );
    console.log(
      `  (forge measured ~2.65M gas per 12,000 B chunk, ~0.57M for 2,112 B, ~2.07M for 9,216 B; seal ~72k)`,
    );
    return;
  }

  const c = { pub, wallet, account } as Required<Clients>;
  const rec = recordTo(state);
  const read = <T>(address: Address, functionName: string, args: readonly unknown[] = []) =>
    pub.readContract({ address, abi: storeArt.abi, functionName, args }) as Promise<T>;

  // 4. store
  let store = state.keystore?.address;
  if (store && (await codeSize(pub, store)) > 0) console.log(`key store already at ${store}`);
  else {
    const r = await send(c, { label: "deploy MlDsaKeyStore", data: deployData }, rec);
    store = r.receipt.contractAddress as Address;
    state.keystore = { alg, address: store, keyHash, length: expanded.length, sealed: false };
    writeState(state);
  }
  await assertCodeSize(pub, store, storeArt.deployedSize, "MlDsaKeyStore");
  if ((await read<Hex>(store, "keyHash")) !== keyHash)
    throw new Error("on-chain keyHash differs from the owner key");

  // 5. appends (resume from the on-chain length)
  if (!(await read<boolean>(store, "isSealed"))) {
    let onChain = Number(await read<number>(store, "length"));
    for (let i = 0, off = 0; i < parts.length; off += parts[i].length, i++) {
      if (off < onChain) continue;
      if (off !== onChain)
        throw new Error(`on-chain length ${onChain} is not on a ${CHUNK}-byte chunk boundary`);
      const data = encodeFunctionData({
        abi: storeArt.abi,
        functionName: "append",
        args: [bytesToHex(parts[i])],
      });
      await send(
        c,
        { label: `append chunk ${i + 1}/${parts.length} (${parts[i].length} B)`, to: store, data },
        rec,
      );
      onChain += parts[i].length;
    }
    // 6. seal
    const data = encodeFunctionData({ abi: storeArt.abi, functionName: "seal" });
    await send(c, { label: "seal MlDsaKeyStore", to: store, data }, rec);
  } else console.log("key store already sealed");
  state.keystore = {
    ...state.keystore,
    alg,
    address: store,
    keyHash,
    length: expanded.length,
    sealed: true,
  };
  writeState(state);

  // self-test through the adapter
  const adapter = state.pq?.adapter;
  if (!adapter) throw new Error("no adapter in state: run deploy-pq first");
  const digest = bytesToHex(randomBytes(32));
  const sig = ownerSign(owner, digest);
  const tampered = `${sig.slice(0, 100)}${sig[100] === "0" ? "1" : "0"}${sig.slice(101)}` as Hex;
  const verify = (s: Hex) =>
    pub.readContract({
      address: adapter,
      abi: adapterArt.abi,
      functionName: "verify",
      args: [store, digest, s],
    });
  const ok = await verify(sig);
  const bad = await verify(tampered);
  const g = await pub.estimateGas({
    to: adapter,
    data: encodeFunctionData({
      abi: adapterArt.abi,
      functionName: "verify",
      args: [store, digest, sig],
    }),
  });
  console.log(`self-test: valid -> ${ok}, tampered -> ${bad}; adapter.verify estimate ${g} gas`);
  if (ok !== true || bad !== false) throw new Error("on-chain self-test FAILED");
  console.log("self-test passed");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
