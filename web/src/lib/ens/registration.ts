/**
 * ENSIP-25 verification, both halves (browser-safe: viem public clients and `fetch` only).
 *
 * ENSIP-25 runs registry -> ENS: the agent's entry in an ERC-8004 registry names an ENS name, and that
 * name carries `agent-registration[<registry 7930>][<agentId>]`. resolveAgent() only checks the name
 * side (fast). verifyRegistration() adds the registry side: ownerOf/tokenURI on the registry named by
 * the ERC-7930 value, then the registration file at tokenURI must declare this ENS name in an `ENS`
 * service entry (the same field erc8004.ts renders). It never throws; every failure is a status.
 */
import {
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  http,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import { agentRegistrationKey } from "../ensip";
import { decodeEvm } from "../erc7930";
import {
  DEFAULT_SEPOLIA_RPC,
  ERC8004_HEDERA_TESTNET,
  SEPOLIA_CHAIN_ID,
  erc8004IdentityRegistryAbi,
} from "./contracts";
import { getText, type ReadOptions } from "./read";

export type RegistryStatus =
  | "ok"
  | "no-such-agent"
  | "file-unreachable"
  | "file-does-not-name-this-ens"
  | "unsupported-chain"
  | "error";

export type RegistrationCheck = {
  /** ENS side: the name's `agent-registration[...][id]` text record is non-empty. */
  nameRecord: boolean;
  /** Registry side. "ok" means the registry entry's file declares this ENS name. */
  registry: RegistryStatus;
  /** Holder of the agent token in the registry. */
  owner?: Address;
  /** The agent's tokenURI. */
  uri?: string;
  detail?: string;
};

export type RegistrationHint = { registry7930: Hex | string; agentId: string | bigint };

export type VerifyRegistrationOptions = ReadOptions & {
  /** Injected fetch (tests); defaults to globalThis.fetch. */
  fetch?: typeof fetch;
  /** Client for the registry's chain; by default Hedera testnet (296) via hashio or Sepolia. */
  registryClient?: PublicClient;
  /** Skip the ENS read when the caller already has the record value (e.g. from resolveAgent). */
  nameRecordValue?: string | null;
  timeoutMs?: number;
  maxBytes?: number;
};

export const REGISTRATION_FETCH_TIMEOUT_MS = 8_000;
export const REGISTRATION_MAX_BYTES = 64 * 1024;

const hederaTestnet = {
  id: ERC8004_HEDERA_TESTNET.chainId,
  name: "Hedera Testnet",
  nativeCurrency: { name: "HBAR", symbol: "HBAR", decimals: 18 },
  rpcUrls: { default: { http: [ERC8004_HEDERA_TESTNET.rpc] } },
} as const;

/** Default public client for a supported registry chain, or null. */
export function registryClientFor(chainId: bigint): PublicClient | null {
  if (chainId === BigInt(ERC8004_HEDERA_TESTNET.chainId)) {
    return createPublicClient({
      chain: hederaTestnet,
      transport: http(ERC8004_HEDERA_TESTNET.rpc),
    }) as PublicClient;
  }
  if (chainId === BigInt(SEPOLIA_CHAIN_ID)) {
    return createPublicClient({
      chain: sepolia,
      transport: http(DEFAULT_SEPOLIA_RPC),
    }) as PublicClient;
  }
  return null;
}

const msg = (e: unknown) =>
  e instanceof BaseError ? e.shortMessage : e instanceof Error ? e.message : String(e);

function isRevert(e: unknown): boolean {
  return (
    e instanceof BaseError &&
    e.walk((x) => x instanceof ContractFunctionRevertedError) instanceof
      ContractFunctionRevertedError
  );
}

type FileResult = { ok: true; json: unknown } | { ok: false; detail: string };

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

function parseJson(text: string): FileResult {
  try {
    return { ok: true, json: JSON.parse(text) };
  } catch {
    return { ok: false, detail: "registration file is not JSON" };
  }
}

/** Read a response body up to `max` bytes; returns null when it is larger. */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    return buf.length > max ? null : buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** Fetch and parse the registration file. https and base64 JSON data: URIs only. Never throws. */
export async function fetchRegistrationFile(
  uri: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number; maxBytes?: number } = {},
): Promise<FileResult> {
  const max = opts.maxBytes ?? REGISTRATION_MAX_BYTES;
  const dataUri = /^data:([^,]*?);base64,(.*)$/s.exec(uri);
  if (uri.startsWith("data:")) {
    if (!dataUri) return { ok: false, detail: "data: URI is not base64" };
    const media = dataUri[1].split(";")[0].trim().toLowerCase();
    if (media !== "application/json" && media !== "") {
      return { ok: false, detail: `data: URI media type ${media} is not JSON` };
    }
    if ((dataUri[2].length * 3) / 4 > max) return { ok: false, detail: `larger than ${max} bytes` };
    let text: string;
    try {
      text = decodeBase64Utf8(dataUri[2]);
    } catch {
      return { ok: false, detail: "data: URI is not valid base64 UTF-8" };
    }
    return parseJson(text);
  }
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return { ok: false, detail: "tokenURI is not a URL" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, detail: `only https and data: URIs are fetched (got ${url.protocol})` };
  }
  const f = opts.fetch ?? globalThis.fetch;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? REGISTRATION_FETCH_TIMEOUT_MS);
  try {
    const res = await f(url.toString(), {
      signal: ctrl.signal,
      redirect: "follow",
      headers: { accept: "application/json" },
    });
    if (!res.ok) return { ok: false, detail: `HTTP ${res.status}` };
    const len = Number(res.headers.get("content-length"));
    if (Number.isFinite(len) && len > max) return { ok: false, detail: `larger than ${max} bytes` };
    const body = await readCapped(res, max);
    if (!body) return { ok: false, detail: `larger than ${max} bytes` };
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(body);
    } catch {
      return { ok: false, detail: "registration file is not UTF-8" };
    }
    return parseJson(text);
  } catch (e) {
    // Network errors, CORS refusals (TypeError in browsers) and timeouts all land here.
    const aborted = ctrl.signal.aborted;
    return { ok: false, detail: aborted ? "timed out" : `fetch failed: ${msg(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

function safeNormalize(s: string): string | null {
  try {
    return normalize(s.trim());
  } catch {
    return null;
  }
}

/**
 * True when the ERC-8004 registration file declares `name` in a service entry named "ENS"
 * (case-insensitive), compared after ENS normalisation. Matches what renderRegistrationFile writes.
 */
export function fileNamesEns(file: unknown, name: string): boolean {
  const want = safeNormalize(name);
  if (!want || !file || typeof file !== "object") return false;
  const services = (file as { services?: unknown }).services;
  if (!Array.isArray(services)) return false;
  return services.some((s) => {
    if (!s || typeof s !== "object") return false;
    const { name: n, endpoint } = s as { name?: unknown; endpoint?: unknown };
    return (
      typeof n === "string" &&
      n.toLowerCase() === "ens" &&
      typeof endpoint === "string" &&
      safeNormalize(endpoint) === want
    );
  });
}

/**
 * Full ENSIP-25 check of one registration hint (from resolveAgent().registrations or the
 * `agent-registry` text). Browser-safe; never throws.
 */
export async function verifyRegistration(
  name: string,
  hint: RegistrationHint,
  opts: VerifyRegistrationOptions = {},
): Promise<RegistrationCheck> {
  let nameRecord = false;
  let norm: string;
  try {
    norm = normalize(name);
  } catch (e) {
    return { nameRecord, registry: "error", detail: `invalid ENS name: ${msg(e)}` };
  }
  const agentId = String(hint.agentId);
  if (!/^\d+$/.test(agentId))
    return { nameRecord, registry: "error", detail: "agent id is not decimal" };

  let chainId: bigint;
  let registry: Address | undefined;
  try {
    ({ chainId, address: registry } = decodeEvm(hint.registry7930));
  } catch (e) {
    return {
      nameRecord,
      registry: "error",
      detail: `registry is not an ERC-7930 address: ${msg(e)}`,
    };
  }

  // Name side.
  try {
    const value =
      opts.nameRecordValue !== undefined
        ? opts.nameRecordValue
        : await getText(norm, agentRegistrationKey(hint.registry7930, agentId), opts);
    nameRecord = !!value;
  } catch {
    nameRecord = false;
  }

  if (!registry) return { nameRecord, registry: "error", detail: "ERC-7930 value has no address" };
  const client = opts.registryClient ?? registryClientFor(chainId);
  if (!client) {
    return {
      nameRecord,
      registry: "unsupported-chain",
      detail: `chain ${chainId} is not supported`,
    };
  }

  // Registry side.
  const id = BigInt(agentId);
  let owner: Address;
  try {
    owner = await client.readContract({
      address: registry,
      abi: erc8004IdentityRegistryAbi,
      functionName: "ownerOf",
      args: [id],
    });
  } catch (e) {
    if (isRevert(e))
      return { nameRecord, registry: "no-such-agent", detail: `agent ${agentId} does not exist` };
    return { nameRecord, registry: "error", detail: `ownerOf failed: ${msg(e)}` };
  }
  let uri: string;
  try {
    uri = await client.readContract({
      address: registry,
      abi: erc8004IdentityRegistryAbi,
      functionName: "tokenURI",
      args: [id],
    });
  } catch (e) {
    return { nameRecord, registry: "error", owner, detail: `tokenURI failed: ${msg(e)}` };
  }
  if (!uri)
    return { nameRecord, registry: "file-unreachable", owner, uri, detail: "empty tokenURI" };

  const file = await fetchRegistrationFile(uri, opts);
  if (!file.ok)
    return { nameRecord, registry: "file-unreachable", owner, uri, detail: file.detail };
  if (!fileNamesEns(file.json, norm)) {
    return {
      nameRecord,
      registry: "file-does-not-name-this-ens",
      owner,
      uri,
      detail: `no "ENS" service with endpoint ${norm}`,
    };
  }
  return { nameRecord, registry: "ok", owner, uri };
}
