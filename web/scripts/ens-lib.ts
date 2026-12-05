/**
 * Shared plumbing for the ENS / ERC-8004 scripts: env, arguments, accounts, step simulation and sending.
 *
 * Rules: secrets come only from env (loaded from web/.env when present) and are never printed. Only
 * names of env variables and public values (addresses, hashes) are logged.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  decodeErrorResult,
  formatEther,
  http,
  isHex,
  type Abi,
  type Account,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import {
  DEFAULT_SEPOLIA_RPC,
  ERC8004_HEDERA_TESTNET,
  SEPOLIA_EXPLORER,
  erc8004IdentityRegistryAbi,
  ethRegistrarAbi,
  ethRegistryAbi,
  mockUsdcAbi,
  permissionedResolverAbi,
  universalResolverAbi,
  userRegistryAbi,
  verifiableFactoryAbi,
} from "../src/lib/ens/contracts";

export const WEB_DIR = path.resolve(import.meta.dirname, "..");

/** EIP-7825 per-transaction gas cap (2^24), active on Sepolia since Fusaka. */
export const TX_GAS_CAP = BigInt(16_777_216);
/** Split record multicalls above this, well under the cap. */
export const SAFE_TX_GAS = BigInt(8_000_000);

// ---------------------------------------------------------------- env and args

let envLoaded = false;
/** Load web/.env if it exists. Values are never printed. */
export function loadEnv(): void {
  if (envLoaded) return;
  envLoaded = true;
  const file = path.join(WEB_DIR, ".env");
  if (existsSync(file)) process.loadEnvFile(file);
}

export function args<T extends NonNullable<ParseArgsConfig["options"]>>(options: T) {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
      ...options,
    },
    allowPositionals: false,
    strict: true,
  });
  return values;
}

export function fail(msg: string): never {
  console.error(`error: ${msg}`);
  process.exit(1);
}

export function readJson(file: string): unknown {
  const p = path.resolve(file);
  if (!existsSync(p)) fail(`file not found: ${p}`);
  return JSON.parse(readFileSync(p, "utf8"));
}

export function writeJson(file: string, value: unknown): void {
  writeFileSync(path.resolve(file), `${JSON.stringify(value, null, 2)}\n`);
}

// ---------------------------------------------------------------- clients and accounts

export function sepoliaRpc(): string {
  loadEnv();
  return process.env.SEPOLIA_RPC_URL || DEFAULT_SEPOLIA_RPC;
}

export function sepoliaPublic(): PublicClient {
  return createPublicClient({ chain: sepolia, transport: http(sepoliaRpc()) }) as PublicClient;
}

export const hederaTestnet: Chain = {
  id: ERC8004_HEDERA_TESTNET.chainId,
  name: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [ERC8004_HEDERA_TESTNET.rpc] } },
  blockExplorers: { default: { name: "HashScan", url: ERC8004_HEDERA_TESTNET.explorer } },
};

export function hederaRpc(): string {
  loadEnv();
  return process.env.HEDERA_RPC_URL || ERC8004_HEDERA_TESTNET.rpc;
}

export function hederaPublic(): PublicClient {
  return createPublicClient({ chain: hederaTestnet, transport: http(hederaRpc()) }) as PublicClient;
}

export type Signer = { account: Account; throwaway: boolean };

/**
 * Account from a private-key env variable. With `allowThrowaway` (dry runs) a missing variable gives a
 * random, unfunded key used only as `from` in simulations.
 */
export function signerFromEnv(envName: string, allowThrowaway: boolean): Signer {
  loadEnv();
  const raw = process.env[envName];
  if (raw) {
    const key = (raw.startsWith("0x") ? raw : `0x${raw}`) as Hex;
    if (!isHex(key) || key.length !== 66) fail(`${envName} is not a 32-byte hex private key`);
    return { account: privateKeyToAccount(key), throwaway: false };
  }
  if (!allowThrowaway) fail(`${envName} is not set (put it in web/.env)`);
  return { account: privateKeyToAccount(generatePrivateKey()), throwaway: true };
}

export function describeSigner(role: string, envName: string, s: Signer): string {
  return `${role}: ${s.account.address}${s.throwaway ? ` (throwaway random key: ${envName} not set)` : ` (from ${envName})`}`;
}

// ---------------------------------------------------------------- errors

const ERROR_ABI: Abi = (() => {
  const seen = new Set<string>();
  const out: Abi[number][] = [];
  for (const abi of [
    ethRegistrarAbi,
    ethRegistryAbi,
    userRegistryAbi,
    verifiableFactoryAbi,
    permissionedResolverAbi,
    mockUsdcAbi,
    universalResolverAbi,
    erc8004IdentityRegistryAbi,
  ] as readonly Abi[]) {
    for (const item of abi) {
      if (item.type !== "error") continue;
      const sig = `${item.name}(${item.inputs.map((i) => i.type).join(",")})`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push(item);
    }
  }
  return out;
})();

export type DecodedRevert = { name: string; args: readonly unknown[]; raw: Hex };

/** Decode revert data against every custom error of the contracts we call. */
export function decodeRevert(data: Hex | undefined): DecodedRevert | null {
  if (!data || data === "0x") return null;
  try {
    const r = decodeErrorResult({ abi: ERROR_ABI, data });
    return { name: r.errorName, args: (r.args ?? []) as readonly unknown[], raw: data };
  } catch {
    return { name: "unknown", args: [], raw: data };
  }
}

function findRevertData(e: unknown): Hex | undefined {
  let cur: unknown = e;
  for (let i = 0; i < 10 && cur; i++) {
    const c = cur as { data?: unknown; raw?: unknown; cause?: unknown };
    if (typeof c.raw === "string" && isHex(c.raw)) return c.raw;
    if (typeof c.data === "string" && isHex(c.data)) return c.data;
    if (c.data && typeof c.data === "object" && "data" in (c.data as object)) {
      const d = (c.data as { data?: unknown }).data;
      if (typeof d === "string" && isHex(d)) return d;
    }
    cur = c.cause;
  }
  return undefined;
}

export function explainError(e: unknown): string {
  const rev = decodeRevert(findRevertData(e));
  if (rev && rev.name !== "unknown") return `${rev.name}(${rev.args.map(String).join(", ")})`;
  if (e instanceof BaseError) return e.shortMessage;
  return e instanceof Error ? e.message : String(e);
}

// ---------------------------------------------------------------- steps

export type Step = {
  label: string;
  from: Address;
  to: Address;
  data: Hex;
  value?: bigint;
  /** Seconds of chain time that must pass before this step (commit-reveal). */
  waitBefore?: number;
};

export type StepResult = {
  step: Step;
  ok: boolean;
  gasUsed: bigint;
  error?: string;
  data: Hex;
  logs: unknown[];
};

const fmtGas = (g: bigint) => g.toLocaleString("en-US");

/**
 * Simulate `steps` in order with eth_simulateV1: one block per step, block time advanced by 12 s plus
 * any `waitBefore`, every sender given 100 ETH by state override. Later steps see earlier steps' state.
 * `extraCalls` run in one final block (read-backs). Returns per-step results.
 */
export async function simulateSteps(
  client: PublicClient,
  steps: readonly Step[],
  extraCalls: readonly { from?: Address; to: Address; data: Hex }[] = [],
): Promise<{
  results: StepResult[];
  extra: { ok: boolean; data: Hex; error?: string }[];
  endTime: bigint;
}> {
  const latest = await client.getBlock({ blockTag: "latest" });
  let t = latest.timestamp;
  const senders = [
    ...new Set([
      ...steps.map((s) => s.from),
      ...extraCalls.flatMap((c) => (c.from ? [c.from] : [])),
    ]),
  ];
  const stateOverrides = senders.map((address) => ({
    address,
    balance: BigInt(100) * BigInt(10) ** BigInt(18),
  }));
  const blocks = steps.map((s, i) => {
    t += BigInt(12 + (s.waitBefore ?? 0));
    return {
      blockOverrides: { time: t },
      ...(i === 0 ? { stateOverrides } : {}),
      calls: [{ account: s.from, to: s.to, data: s.data, value: s.value ?? BigInt(0) }],
    };
  });
  if (extraCalls.length) {
    t += BigInt(12);
    blocks.push({
      blockOverrides: { time: t },
      ...(blocks.length === 0 ? { stateOverrides } : {}),
      calls: extraCalls.map((c) => ({
        account: c.from ?? "0x0000000000000000000000000000000000000001",
        to: c.to,
        data: c.data,
        value: BigInt(0),
      })),
    });
  }
  if (blocks.length === 0) return { results: [], extra: [], endTime: t };
  const out = await client.simulateBlocks({ blocks, validation: false });
  const results: StepResult[] = steps.map((step, i) => {
    const call = out[i].calls[0] as {
      status: string;
      gasUsed: bigint;
      data: Hex;
      logs?: unknown[];
      error?: Error;
    };
    const ok = call.status === "success";
    const rev = ok ? null : decodeRevert(call.data);
    return {
      step,
      ok,
      gasUsed: call.gasUsed,
      data: call.data,
      logs: call.logs ?? [],
      ...(ok
        ? {}
        : {
            error:
              rev && rev.name !== "unknown"
                ? `${rev.name}(${rev.args.map(String).join(", ")})`
                : (call.error?.message.split("\n")[0] ?? `revert ${call.data}`),
          }),
    };
  });
  const extra = extraCalls.length
    ? (out[out.length - 1].calls as { status: string; data: Hex; error?: Error }[]).map((c) => ({
        ok: c.status === "success",
        data: c.data,
        ...(c.status === "success"
          ? {}
          : { error: decodeRevert(c.data)?.name ?? c.error?.message.split("\n")[0] }),
      }))
    : [];
  return { results, extra, endTime: t };
}

export async function printSimulation(
  client: PublicClient,
  results: readonly StepResult[],
  unit = "ETH",
): Promise<boolean> {
  const gasPrice = await client.getGasPrice();
  let total = BigInt(0);
  let allOk = true;
  for (const [i, r] of results.entries()) {
    total += r.gasUsed;
    allOk &&= r.ok;
    const wait = r.step.waitBefore ? ` (after waiting ${r.step.waitBefore} s)` : "";
    console.log(
      `  ${String(i + 1).padStart(2)}. ${r.ok ? "ok  " : "FAIL"} ${r.step.label}${wait}: gas ${fmtGas(r.gasUsed)}${r.ok ? "" : ` -> ${r.error}`}`,
    );
  }
  console.log(
    `  total gas ${fmtGas(total)}; at the current gas price (${formatEther(gasPrice, "gwei")} gwei) about ${formatEther(total * gasPrice)} ${unit}`,
  );
  return allOk;
}

export function txLink(hash: Hex, explorer = SEPOLIA_EXPLORER): string {
  return `${explorer}/tx/${hash}`;
}

/** Send steps one by one: estimate (fails fast with a decoded error), send, wait, print the link. */
export async function sendSteps(
  client: PublicClient,
  chain: Chain,
  account: Account,
  steps: readonly Step[],
  explorer = SEPOLIA_EXPLORER,
): Promise<TransactionReceipt[]> {
  const wallet = createWalletClient({
    account,
    chain,
    transport: http(chain.id === sepolia.id ? sepoliaRpc() : hederaRpc()),
  });
  const receipts: TransactionReceipt[] = [];
  for (const s of steps) {
    if (s.from.toLowerCase() !== account.address.toLowerCase())
      fail(`step "${s.label}" is for ${s.from}, not ${account.address}`);
    let gas: bigint;
    try {
      gas = await client.estimateGas({ account, to: s.to, data: s.data, value: s.value });
    } catch (e) {
      fail(`${s.label}: would revert: ${explainError(e)}`);
    }
    const gasLimit = (gas * BigInt(12)) / BigInt(10);
    // Hedera's JSON-RPC relay: send legacy transactions priced at eth_gasPrice.
    const hash =
      chain.id === sepolia.id
        ? await wallet.sendTransaction({
            to: s.to,
            data: s.data,
            value: s.value,
            gas: gasLimit,
            chain,
          })
        : await wallet.sendTransaction({
            to: s.to,
            data: s.data,
            value: s.value,
            gas: gasLimit,
            chain,
            type: "legacy",
            gasPrice: await client.getGasPrice(),
          });
    console.log(`  sent ${s.label}: ${txLink(hash, explorer)}`);
    const receipt = await client.waitForTransactionReceipt({ hash, timeout: 300_000 });
    if (receipt.status !== "success")
      fail(`${s.label} reverted on chain: ${txLink(hash, explorer)}`);
    console.log(`    mined in block ${receipt.blockNumber}, gas ${fmtGas(receipt.gasUsed)}`);
    receipts.push(receipt);
  }
  return receipts;
}

/** Wait until the chain's latest block timestamp is >= `t` (seconds). */
export async function waitForChainTime(client: PublicClient, t: bigint): Promise<void> {
  for (;;) {
    const b = await client.getBlock({ blockTag: "latest" });
    if (b.timestamp >= t) return;
    const left = Number(t - b.timestamp);
    console.log(`  waiting for chain time: ${left} s left`);
    await new Promise((r) => setTimeout(r, Math.min(Math.max(left, 4), 15) * 1000));
  }
}

export async function ensureCode(client: PublicClient, address: Address): Promise<boolean> {
  const code = await client.getCode({ address });
  return !!code && code !== "0x";
}
