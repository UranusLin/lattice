/**
 * Minimal Hedera testnet helpers for the deploy and smoke scripts.
 * Deliberately independent of web/src/lib/chain (in flux): ABIs and bytecode are read from contracts/out at run time.
 *
 * Units (docs.hedera.com/evm/differences/hbar-decimals):
 *   inside contracts and in function arguments: tinybars (8 decimals);
 *   JSON-RPC `value`, balances and gas price: weibars (18 decimals). 1 tinybar = 1e10 weibars.
 *   The relay rejects a non-zero `value` below 1e10 weibars.
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Account,
  type Address,
  type Hash,
  type Hex,
  type PublicClient,
  type TransactionReceipt,
  type WalletClient,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";

// ---------------------------------------------------------------- paths

export const WEB_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const REPO_DIR = resolve(WEB_DIR, "..");
export const CONTRACTS_OUT = resolve(REPO_DIR, "contracts/out");
export const F1600_HEX = resolve(REPO_DIR, "contracts/lib/ETHDILITHIUM/test/f1600_170.hex");
export const STATE_FILE = resolve(WEB_DIR, "deployments/hedera-testnet.json");
export const SMOKE_FILE = resolve(WEB_DIR, "deployments/hedera-testnet-smoke.json");
export const SECRETS_DIR = resolve(WEB_DIR, ".secrets");
export const OWNER_KEY_FILE = resolve(SECRETS_DIR, "owner-mldsa.json");
export const AGENT_PUBLIC_FILE = resolve(WEB_DIR, "agent-public.json");

// ---------------------------------------------------------------- constants (overridable by env)

/** SaucerSwap V2 and HTS tokens on testnet (docs.saucerswap.finance/developers/contracts, checked live). */
export const ADDR = {
  router: (process.env.SAUCER_ROUTER ?? "0x0000000000000000000000000000000000159398") as Address, // V2 SwapRouter 0.0.1414040
  quoter: (process.env.SAUCER_QUOTER ?? "0x00000000000000000000000000000000001535b2") as Address, // V2 QuoterV2 0.0.1390002
  whbar: (process.env.WHBAR_TOKEN ?? "0x0000000000000000000000000000000000003ad2") as Address, // WHBAR token 0.0.15058
  usdc: (process.env.USDC_TOKEN ?? "0x0000000000000000000000000000000000001549") as Address, // USDC 0.0.5449, 6 dec
};
export const POOL_FEE = 3000; // HBAR/USDC V2 pool fee tier
export const F1600_CODEHASH =
  "0x4afb4435879cdf8e50474c7aab2bc3a679caed432550ad6dba64f509309a817b" as Hex;
export const GAS_CAP = 14_500_000n;
export const GAS_MARGIN_PCT = 115n;

export const TINYBAR = 10n ** 10n; // weibars per tinybar
export const hbarToTinybars = (hbar: number): bigint => BigInt(Math.round(hbar * 1e8));
export const tinybarsToWeibars = (tb: bigint): bigint => tb * TINYBAR;
export const weibarsToHbar = (wb: bigint): string => (Number(wb / TINYBAR) / 1e8).toFixed(8);

export const hederaTestnet = defineChain({
  id: 296,
  name: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: ["https://testnet.hashio.io/api"] } },
  blockExplorers: { default: { name: "HashScan", url: "https://hashscan.io/testnet" } },
});

export const hashscanTx = (h: Hash) => `https://hashscan.io/testnet/transaction/${h}`;
export const hashscanContract = (a: Address) => `https://hashscan.io/testnet/contract/${a}`;

// ---------------------------------------------------------------- env and args

/** Loads web/.env if present (values never printed) and returns the named variable, or throws naming it. */
export function loadEnv(): void {
  const envFile = resolve(WEB_DIR, ".env");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name} (set it in web/.env; see web/.env.example)`);
  return v;
}

export type Args = { flags: Set<string>; opts: Map<string, string> };

/** `--flag` and `--opt value` parser. */
export function parseArgs(argv = process.argv.slice(2)): Args {
  const flags = new Set<string>();
  const opts = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) throw new Error(`unexpected argument ${a}`);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      opts.set(a.slice(2), next);
      i++;
    } else flags.add(a.slice(2));
  }
  return { flags, opts };
}

// ---------------------------------------------------------------- clients

export type Clients = { pub: PublicClient; wallet?: WalletClient; account?: Account };

export function rpcUrl(): string {
  return process.env.HEDERA_RPC_URL || "https://testnet.hashio.io/api";
}

export function publicClient(): PublicClient {
  return createPublicClient({
    chain: hederaTestnet,
    transport: http(rpcUrl(), { timeout: 120_000, retryCount: 2 }),
  });
}

/** Wallet for the private key in env `name`. In dry-run mode the key is optional. */
export function walletFor(
  name: string,
  optional = false,
): { wallet?: WalletClient; account?: Account } {
  const raw = process.env[name];
  if (!raw) {
    if (optional) return {};
    throw new Error(`missing env ${name}`);
  }
  const account = privateKeyToAccount((raw.startsWith("0x") ? raw : `0x${raw}`) as Hex);
  const wallet = createWalletClient({
    account,
    chain: hederaTestnet,
    transport: http(rpcUrl(), { timeout: 180_000 }),
  });
  return { wallet, account };
}

// ---------------------------------------------------------------- artifacts

export type Artifact = { abi: Abi; bytecode: Hex; deployedSize: number };

/** Reads contracts/out/<file>/<name>.json (run `forge build` in contracts/ first). */
export function artifact(file: string, name: string): Artifact {
  const p = resolve(CONTRACTS_OUT, file, `${name}.json`);
  if (!existsSync(p)) throw new Error(`artifact ${p} not found: run \`forge build\` in contracts/`);
  const j = JSON.parse(readFileSync(p, "utf8")) as {
    abi: Abi;
    bytecode: { object: Hex };
    deployedBytecode: { object: Hex };
  };
  return {
    abi: j.abi,
    bytecode: j.bytecode.object,
    deployedSize: (j.deployedBytecode.object.length - 2) / 2,
  };
}

/** Initcode of the Keccak-f[1600] helper: PUSH2 n, DUP1, PUSH2 0x000b, PUSH0, CODECOPY, PUSH0, RETURN, runtime. */
export function f1600Initcode(): { initcode: Hex; runtimeSize: number } {
  const runtime = readFileSync(F1600_HEX, "utf8").trim().replace(/^0x/, "");
  const n = runtime.length / 2;
  return {
    initcode: `0x61${n.toString(16).padStart(4, "0")}8061000b5f395ff3${runtime}`,
    runtimeSize: n,
  };
}

// ---------------------------------------------------------------- state

export type TxRecord = {
  label: string;
  hash: Hash;
  gasUsed: string;
  gasLimit: string;
  status: string;
  at: string;
};
export type State = {
  network: "hedera-testnet";
  chainId: 296;
  pq?: { alg: string; helper?: Address; verifier?: Address; adapter?: Address };
  keystore?: { alg: string; address?: Address; keyHash?: Hex; length?: number; sealed?: boolean };
  vault?: VaultEntry;
  /** Vaults replaced by `deploy-vault.ts --new`, newest last, each with the txs that built it. */
  previousVaults?: (VaultEntry & { retiredAt: string; txs: TxRecord[] })[];
  /** Funds moved from a previous vault by deploy-migrate.ts (PQ-signed withdraws, then pause). */
  migration?: {
    from: Address;
    to: Address;
    txs: TxRecord[];
    before?: Record<string, string>;
    after?: Record<string, string>;
    done?: boolean;
  };
  txs: TxRecord[];
};

export type TokenCfg = { fee: number; maxInPerTrade: string; dailyInLimit: string };
export type VaultEntry = {
  address?: Address;
  owner?: Address;
  agent?: Address;
  associated?: string[];
  tokenConfigs?: Record<string, TokenCfg>;
  funded?: string;
  agentFunded?: string;
  agentSetUntil?: number;
};

/** Labels of the txs that belong to a vault (vs the shared PQ stack and key store). */
export const isVaultTx = (label: string) =>
  /^(deploy Vault|vault\.|fund vault|fund agent)/.test(label);

export function readState(): State {
  if (!existsSync(STATE_FILE)) return { network: "hedera-testnet", chainId: 296, txs: [] };
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
}

export function writeJson(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify(value, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n",
  );
}

export function writeState(s: State): void {
  writeJson(STATE_FILE, s);
}

/** Record callback that appends to the deploy state and saves it. */
export const recordTo = (s: State) => (r: TxRecord) => {
  s.txs.push(r);
  writeState(s);
};

// ---------------------------------------------------------------- transactions

export function withMargin(estimate: bigint): bigint {
  const g = (estimate * GAS_MARGIN_PCT) / 100n;
  if (g > GAS_CAP) {
    if (estimate > GAS_CAP) throw new Error(`gas estimate ${estimate} exceeds the ${GAS_CAP} cap`);
    return GAS_CAP;
  }
  return g;
}

export type SendOpts = {
  label: string;
  data: Hex;
  to?: Address; // undefined = contract creation
  value?: bigint; // weibars
  gas?: bigint; // manual gas limit (skips estimation)
  expectRevert?: boolean;
};

export type SendResult = {
  hash: Hash;
  receipt: TransactionReceipt;
  gasLimit: bigint;
  record: TxRecord;
};

/** Gas price from the relay (weibars per gas); Hedera has no fee market, legacy transactions are fine. */
export async function gasPrice(pub: PublicClient): Promise<bigint> {
  return pub.getGasPrice();
}

/** Estimates gas for a transaction from `from` (works for not-yet-existing senders only without `from`). */
export async function estimate(pub: PublicClient, o: SendOpts, from?: Address): Promise<bigint> {
  return pub.estimateGas({ account: from, to: o.to, data: o.data, value: o.value });
}

/**
 * Estimate (+15%, cap 14.5M), send, wait, check status, print HashScan link. `onRecord` runs before the status
 * check, so a reverted transaction is still recorded (e.g. appended to a state file).
 */
export async function send(
  c: Required<Clients>,
  o: SendOpts,
  onRecord?: (r: TxRecord) => void,
): Promise<SendResult> {
  const gasLimit = o.gas ?? withMargin(await estimate(c.pub, o, c.account.address));
  const price = await gasPrice(c.pub);
  console.log(
    `  -> ${o.label}: gas limit ${gasLimit}, max cost ${weibarsToHbar(gasLimit * price)} HBAR`,
  );
  const hash = await c.wallet.sendTransaction({
    account: c.account,
    chain: hederaTestnet,
    to: o.to ?? null,
    data: o.data,
    value: o.value,
    gas: gasLimit,
    gasPrice: price,
    type: "legacy",
  });
  const receipt = await c.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  console.log(`     ${receipt.status} gasUsed ${receipt.gasUsed} ${hashscanTx(hash)}`);
  const record: TxRecord = {
    label: o.label,
    hash,
    gasUsed: receipt.gasUsed.toString(),
    gasLimit: gasLimit.toString(),
    status: receipt.status,
    at: new Date().toISOString(),
  };
  onRecord?.(record);
  // Give the mirror node time to index the transaction before the caller reads state.
  await new Promise((r) => setTimeout(r, 4000));
  if (receipt.status !== "success" && !o.expectRevert)
    throw new Error(`${o.label} reverted: ${hashscanTx(hash)}`);
  return { hash, receipt, gasLimit, record };
}

/** Runtime size of `addr` in bytes (0 if none). */
export async function codeSize(pub: PublicClient, addr: Address): Promise<number> {
  const code = await pub.getCode({ address: addr });
  return code ? (code.length - 2) / 2 : 0;
}

export async function assertCodeSize(
  pub: PublicClient,
  addr: Address,
  expected: number,
  what: string,
) {
  // The relay serves eth_getCode from the mirror node, which lags a few seconds behind consensus.
  let size = await codeSize(pub, addr);
  for (let i = 0; i < 10 && size !== expected; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    size = await codeSize(pub, addr);
  }
  if (size !== expected)
    throw new Error(`${what} at ${addr}: runtime ${size} B on chain, expected ${expected} B`);
  console.log(`     ${what}: runtime ${size} B matches the artifact (${hashscanContract(addr)})`);
}

/**
 * Polls `read` until `ok(value)` (the relay reads from the mirror node, which lags consensus). Use it after a
 * PQ-signed transaction before reading the next digest, so the next signature is over the incremented nonce.
 */
export async function waitUntil<T>(
  what: string,
  read: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 30,
): Promise<T> {
  for (let i = 0; i < tries; i++) {
    const v = await read();
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`timed out waiting for ${what}`);
}
