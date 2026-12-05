/**
 * Moves all funds from the previous vault to the current one with the OLD vault's PQ-gated withdraw, then pauses
 * the old vault (state: web/deployments/hedera-testnet.json, `migration`):
 *   0. pause() on the old vault first (stops agent trades; withdraw is not pause-gated)
 *   1. withdraw(USDC, full balance, newVault, pqSig over oldVault.withdrawDigest(...))   (new vault must allow USDC)
 *   2. withdraw(HBAR = address(0), full balance, newVault, pqSig)
 * Before/after balances of both vaults are printed and stored. The deployer (the vaults' owner) pays the gas.
 * Re-running skips whatever is already done (zero balance, already paused).
 *
 *   pnpm tsx scripts/deploy-migrate.ts [--dry-run] [--from 0x..]
 * Env: DEPLOYER_PRIVATE_KEY, HEDERA_RPC_URL, PQ_LEVEL.
 */
import { encodeFunctionData, getAddress, isAddress, parseAbi, type Address, type Hex } from "viem";
import {
  ADDR,
  artifact,
  loadEnv,
  parseArgs,
  publicClient,
  readState,
  send,
  walletFor,
  weibarsToHbar,
  writeState,
  type Clients,
  type State,
  type TxRecord,
  waitUntil,
} from "./lib/hedera";
import { loadOwnerKey, ownerSign, pqLevel } from "./lib/owner-key";

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

async function main(): Promise<void> {
  loadEnv();
  const args = parseArgs();
  const dryRun = args.flags.has("dry-run");
  const pub = publicClient();
  const { wallet, account } = walletFor("DEPLOYER_PRIVATE_KEY");
  const state = readState();
  const vaultAbi = artifact("Vault.sol", "Vault").abi; // withdraw / withdrawDigest / pause unchanged since v1

  const fromOpt = args.opts.get("from");
  if (fromOpt !== undefined && !isAddress(fromOpt)) throw new Error("--from is not an address");
  const from = fromOpt ? getAddress(fromOpt) : state.previousVaults?.at(-1)?.address;
  const to = state.vault?.address;
  if (!from || !to) throw new Error("need a previous vault and a current vault in the state file");
  if (getAddress(from) === getAddress(to)) throw new Error("old and new vault are the same");

  const readAt = <T>(address: Address, functionName: string, a: readonly unknown[] = []) =>
    pub.readContract({ address, abi: vaultAbi, functionName, args: a }) as Promise<T>;
  const usdcOf = (a: Address) =>
    pub.readContract({ address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  const tinybarsOf = async (a: Address) => (await pub.getBalance({ address: a })) / 10n ** 10n;
  const balances = async () => ({
    oldHbarTinybars: (await tinybarsOf(from)).toString(),
    oldUsdcUnits: (await usdcOf(from)).toString(),
    newHbarTinybars: (await tinybarsOf(to)).toString(),
    newUsdcUnits: (await usdcOf(to)).toString(),
  });
  const show = (label: string, b: Record<string, string>) =>
    console.log(
      `${label}: old vault ${weibarsToHbar(BigInt(b.oldHbarTinybars) * 10n ** 10n)} HBAR + ${Number(b.oldUsdcUnits) / 1e6} USDC; ` +
        `new vault ${weibarsToHbar(BigInt(b.newHbarTinybars) * 10n ** 10n)} HBAR + ${Number(b.newUsdcUnits) / 1e6} USDC`,
    );

  console.log(`migrate ${from} -> ${to}`);
  if (!account || (await readAt<Address>(from, "owner")) !== account.address)
    throw new Error("the deployer is not the old vault's owner");
  if (!(await readAt<boolean>(to, "isTokenAllowed", [ADDR.usdc])))
    throw new Error("the new vault does not allow USDC yet: run deploy-vault.ts first");
  const owner = loadOwnerKey();
  if (owner.alg !== pqLevel()) throw new Error(`owner key is ${owner.alg}, PQ_LEVEL differs`);

  const before = await balances();
  show("before", before);
  const resuming = state.migration?.from === from && state.migration.to === to;
  if (!resuming && before.oldHbarTinybars === "0" && before.oldUsdcUnits === "0")
    throw new Error(`source vault ${from} is empty: wrong --from? refusing to pause it`);
  if (dryRun) return;

  const mig: NonNullable<State["migration"]> =
    state.migration && state.migration.from === from && state.migration.to === to
      ? state.migration
      : { from, to, txs: [] as TxRecord[], before };
  state.migration = mig;
  writeState(state);
  const c = { pub, wallet, account } as Required<Clients>;
  const rec = (r: TxRecord) => {
    mig.txs.push(r);
    writeState(state);
  };
  const call = (label: string, functionName: string, a: readonly unknown[]) =>
    send(
      c,
      { label, to: from, data: encodeFunctionData({ abi: vaultAbi, functionName, args: a }) },
      rec,
    );
  const pqWithdraw = async (token: Address, amount: bigint, what: string) => {
    const nonce = await readAt<bigint>(from, "pqNonce");
    const digest = await readAt<Hex>(from, "withdrawDigest", [token, amount, to]);
    const sig = ownerSign(owner, digest);
    await call(`old vault withdraw ${what} to new vault (PQ-signed)`, "withdraw", [
      token,
      amount,
      to,
      sig,
    ]);
    await waitUntil(
      "old vault pqNonce",
      () => readAt<bigint>(from, "pqNonce"),
      (n) => n > nonce,
    );
  };

  // 0. pause first: stops agent trades (the agent host may still point at the old vault); withdraw is not
  // pause-gated, so the owner can still empty it.
  if (await readAt<boolean>(from, "paused")) console.log("old vault already paused");
  else {
    await call("old vault pause()", "pause", []);
    await waitUntil(
      "old vault paused",
      () => readAt<boolean>(from, "paused"),
      (p) => p,
    );
  }

  // 1. USDC
  const usdc = await usdcOf(from);
  if (usdc > 0n) await pqWithdraw(ADDR.usdc, usdc, `${Number(usdc) / 1e6} USDC`);
  else console.log("old vault holds no USDC");

  // 2. HBAR (full balance, in tinybars as the contract counts it)
  const hbar = await tinybarsOf(from);
  if (hbar > 0n) await pqWithdraw(ZERO, hbar, `${Number(hbar) / 1e8} HBAR`);
  else console.log("old vault holds no HBAR");

  await waitUntil(
    "old vault balances to read zero",
    balances,
    (b) => b.oldHbarTinybars === "0" && b.oldUsdcUnits === "0",
    15,
  ).catch(() => undefined);
  const after = await balances();
  show("after", after);
  mig.after = after;
  mig.done = BigInt(after.oldHbarTinybars) === 0n && BigInt(after.oldUsdcUnits) === 0n;
  writeState(state);
  if (!mig.done) throw new Error("old vault is not empty after migration");
  console.log("migration done");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
