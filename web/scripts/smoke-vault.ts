/**
 * Smoke test of the deployed vault on Hedera testnet. Owner = DEPLOYER_PRIVATE_KEY, agent = AGENT_ECDSA_PRIVATE_KEY.
 *   a. agent rebalance 1 HBAR -> USDC, minOut = QuoterV2 quote - 3%                     expect success
 *   b. agent rebalance 6 HBAR -> USDC (> maxPerTrade 5)                                 expect OverTradeLimit
 *      (--send-refused also sends it once with a manual gas limit, so a failed tx shows on HashScan)
 *   c. agent propose 8 HBAR -> USDC; owner approve(id, ML-DSA signature)                expect success
 *   d. owner approve(id) again (simulation only)                                         expect ProposalNotPending
 *   e. agent rebalance 0.5 USDC -> HBAR (after the cooldown), exercises the unwrap path expect success
 * Results (tx hashes, gas) go to web/deployments/hedera-testnet-smoke.json.
 *
 *   pnpm tsx scripts/smoke-vault.ts [--send-refused] [--only a,b,c,d,e]
 * Env: DEPLOYER_PRIVATE_KEY, AGENT_ECDSA_PRIVATE_KEY, HEDERA_RPC_URL, PQ_LEVEL.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  encodeFunctionData,
  encodePacked,
  keccak256,
  parseAbi,
  toHex,
  type Abi,
  type Address,
  type Hex,
} from "viem";
import {
  ADDR,
  POOL_FEE,
  SMOKE_FILE,
  artifact,
  hbarToTinybars,
  loadEnv,
  parseArgs,
  publicClient,
  readState,
  send,
  walletFor,
  writeJson,
  type Clients,
  type TxRecord,
} from "./lib/hedera";
import { loadOwnerKey, ownerSign } from "./lib/owner-key";

const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);
const erc20Abi = parseAbi(["function balanceOf(address) view returns (uint256)"]);

type Trade = {
  tokenIn: Address;
  tokenOut: Address;
  fee: number;
  amountIn: bigint;
  minOut: bigint;
  deadline: bigint;
};
type StepResult = { step: string; pass: boolean; detail: string; txs: TxRecord[] };

const ZERO = "0x0000000000000000000000000000000000000000" as Address;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Name of the custom error in a viem revert, or the first message line. */
function revertName(e: unknown): string {
  if (e instanceof BaseError) {
    const r = e.walk((x) => x instanceof ContractFunctionRevertedError);
    if (r instanceof ContractFunctionRevertedError)
      return r.data?.errorName ?? r.signature ?? r.shortMessage;
    return e.shortMessage;
  }
  return String(e);
}

async function main(): Promise<void> {
  loadEnv();
  const args = parseArgs();
  const only = new Set((args.opts.get("only") ?? "a,b,c,d,e").split(","));
  const pub = publicClient();
  const ownerW = walletFor("DEPLOYER_PRIVATE_KEY");
  const agentW = walletFor("AGENT_ECDSA_PRIVATE_KEY");
  const ownerC = { pub, ...ownerW } as Required<Clients>;
  const agentC = { pub, ...agentW } as Required<Clients>;
  const state = readState();
  const vault = state.vault?.address;
  if (!vault) throw new Error("no vault in state: run deploy-vault first");
  const vaultAbi: Abi = artifact("Vault.sol", "Vault").abi;
  const ownerKey = loadOwnerKey();
  const results: StepResult[] = [];

  const read = <T>(functionName: string, a: readonly unknown[] = []) =>
    pub.readContract({ address: vault, abi: vaultAbi, functionName, args: a }) as Promise<T>;
  const usdcOf = (a: Address) =>
    pub.readContract({ address: ADDR.usdc, abi: erc20Abi, functionName: "balanceOf", args: [a] });
  const quote = async (tokenIn: Address, tokenOut: Address, amountIn: bigint) => {
    const path = encodePacked(["address", "uint24", "address"], [tokenIn, POOL_FEE, tokenOut]);
    const { result } = await pub.simulateContract({
      address: ADDR.quoter,
      abi: quoterAbi,
      functionName: "quoteExactInput",
      args: [path, amountIn],
    });
    return result[0];
  };
  const now = async () => (await pub.getBlock()).timestamp;
  const buy = async (hbar: number, ttl: bigint): Promise<Trade> => {
    const amountIn = hbarToTinybars(hbar);
    const q = await quote(ADDR.whbar, ADDR.usdc, amountIn);
    return {
      tokenIn: ZERO,
      tokenOut: ADDR.usdc,
      fee: POOL_FEE,
      amountIn,
      minOut: (q * 97n) / 100n,
      deadline: (await now()) + ttl,
    };
  };
  const simulate = (c: Required<Clients>, functionName: string, a: readonly unknown[]) =>
    pub.simulateContract({
      account: c.account,
      address: vault,
      abi: vaultAbi,
      functionName,
      args: a,
    });
  const tx = (
    c: Required<Clients>,
    label: string,
    functionName: string,
    a: readonly unknown[],
    gas?: bigint,
  ) =>
    send(
      c,
      {
        label,
        to: vault,
        data: encodeFunctionData({ abi: vaultAbi, functionName, args: a }),
        gas,
        expectRevert: !!gas,
      },
      undefined,
    );
  const run = async (step: string, fn: (txs: TxRecord[]) => Promise<string>) => {
    if (!only.has(step[0])) return;
    const txs: TxRecord[] = [];
    console.log(`\n[${step}]`);
    try {
      const detail = await fn(txs);
      results.push({ step, pass: true, detail, txs });
      console.log(`  PASS ${detail}`);
    } catch (e) {
      const detail = e instanceof Error ? e.message.split("\n")[0] : String(e);
      results.push({ step, pass: false, detail, txs });
      console.log(`  FAIL ${detail}`);
    }
    writeJson(SMOKE_FILE, { vault, at: new Date().toISOString(), results });
  };

  const recordHash = (s: string) => keccak256(toHex(s));

  await run("a rebalance 1 HBAR -> USDC", async (txs) => {
    const t = await buy(1, 600n);
    await simulate(agentC, "rebalance", [t, recordHash("smoke-a")]);
    const before = await usdcOf(vault);
    txs.push(
      (await tx(agentC, "rebalance 1 HBAR -> USDC", "rebalance", [t, recordHash("smoke-a")]))
        .record,
    );
    const got = (await usdcOf(vault)) - before;
    if (got < t.minOut) throw new Error(`received ${got} < minOut ${t.minOut}`);
    return `in ${t.amountIn} tinybars, out ${got} USDC units (minOut ${t.minOut}), gas ${txs[0].gasUsed}`;
  });

  await run("b rebalance 6 HBAR refused", async (txs) => {
    const t = await buy(6, 600n);
    let name = "no revert";
    try {
      await simulate(agentC, "rebalance", [t, recordHash("smoke-b")]);
    } catch (e) {
      name = revertName(e);
    }
    if (name !== "OverTradeLimit") throw new Error(`expected OverTradeLimit, got ${name}`);
    if (args.flags.has("send-refused")) {
      const r = await tx(
        agentC,
        "rebalance 6 HBAR (expected to revert)",
        "rebalance",
        [t, recordHash("smoke-b")],
        400_000n,
      );
      txs.push(r.record);
      if (r.receipt.status !== "reverted")
        throw new Error("the refused trade did not revert on chain");
    }
    return `simulation reverted with ${name}${txs.length ? `; failed tx ${txs[0].hash}` : ""}`;
  });

  let proposalId: bigint | undefined;
  await run("c propose 8 HBAR + PQ approve", async (txs) => {
    const t = await buy(8, 3000n);
    const { result } = await simulate(agentC, "propose", [t, recordHash("smoke-c")]);
    txs.push(
      (await tx(agentC, "propose 8 HBAR -> USDC", "propose", [t, recordHash("smoke-c")])).record,
    );
    proposalId = result as bigint;
    if ((await read<bigint>("proposalCount")) !== proposalId)
      throw new Error("proposal id mismatch");
    const digest = await read<Hex>("approveDigest", [proposalId]);
    const sig = ownerSign(ownerKey, digest);
    const before = await usdcOf(vault);
    const r = await tx(ownerC, `approve(${proposalId}) with ${ownerKey.alg} signature`, "approve", [
      proposalId,
      sig,
    ]);
    txs.push(r.record);
    const got = (await usdcOf(vault)) - before;
    return `proposal ${proposalId}: approve gasUsed ${r.receipt.gasUsed} (limit ${r.gasLimit}), out ${got} USDC units`;
  });

  await run("d approve again refused", async () => {
    const id = proposalId ?? (await read<bigint>("proposalCount"));
    const sig = ownerSign(ownerKey, await read<Hex>("approveDigest", [id]));
    let name = "no revert";
    try {
      await simulate(ownerC, "approve", [id, sig]);
    } catch (e) {
      name = revertName(e);
    }
    if (name !== "ProposalNotPending") throw new Error(`expected ProposalNotPending, got ${name}`);
    return `simulation reverted with ${name}`;
  });

  await run("e rebalance USDC -> HBAR", async (txs) => {
    const policy = await read<{ cooldown: number }>("policy");
    const readyAt = (await read<bigint>("lastRebalanceAt")) + BigInt(policy.cooldown);
    for (let t = await now(); t < readyAt; t = await now()) {
      console.log(`  waiting for the cooldown (${readyAt - t}s)`);
      await sleep(Number(readyAt - t + 3n) * 1000);
    }
    const bal = await usdcOf(vault);
    const amountIn = bal < 1_000_000n ? bal / 2n : 500_000n;
    if (amountIn === 0n) throw new Error("vault holds no USDC");
    const q = await quote(ADDR.usdc, ADDR.whbar, amountIn);
    const t: Trade = {
      tokenIn: ADDR.usdc,
      tokenOut: ZERO,
      fee: POOL_FEE,
      amountIn,
      minOut: (q * 97n) / 100n,
      deadline: (await now()) + 600n,
    };
    await simulate(agentC, "rebalance", [t, recordHash("smoke-e")]);
    const before = await pub.getBalance({ address: vault });
    txs.push(
      (await tx(agentC, "rebalance USDC -> HBAR", "rebalance", [t, recordHash("smoke-e")])).record,
    );
    const gotTinybars = ((await pub.getBalance({ address: vault })) - before) / 10n ** 10n;
    return `in ${amountIn} USDC units, out ${gotTinybars} tinybars (minOut ${t.minOut}), gas ${txs[0].gasUsed}`;
  });

  console.log("\nsummary");
  for (const r of results) console.log(`  ${r.pass ? "PASS" : "FAIL"}  ${r.step}: ${r.detail}`);
  console.log(`written to ${SMOKE_FILE}`);
  if (results.some((r) => !r.pass)) process.exit(1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
