/**
 * The agent's ML-DSA public key for the dashboard: from its ENS name when that resolves, otherwise
 * from this site's /agent-public.json, labelled as such.
 */
import { keccak256, type Address } from "viem";
import { resolveAgent, sepoliaClient } from "../ens/read";
import { fromBase64, isPqAlg, PQ_SIZES, type PqAlg } from "../pq";

export type AgentKey = {
  alg: PqAlg;
  publicKey: Uint8Array;
  source: "ens" | "site";
  /** Why the site key is used, when it is. */
  note?: string;
  address?: Address;
};

/** Parses /agent-public.json: `{ alg, publicKey (base64), agentAddress | address, publicKeyKeccak256? }`. */
export function parseSiteKey(json: unknown): Omit<AgentKey, "source" | "note"> {
  if (!json || typeof json !== "object") throw new Error("agent-public.json is not an object");
  const o = json as Record<string, unknown>;
  if (!isPqAlg(o.alg)) throw new Error("agent-public.json: unsupported alg");
  if (typeof o.publicKey !== "string") throw new Error("agent-public.json: publicKey missing");
  const publicKey = fromBase64(o.publicKey);
  if (publicKey.length !== PQ_SIZES[o.alg].publicKey)
    throw new Error(`agent-public.json: ${o.alg} key must be ${PQ_SIZES[o.alg].publicKey} bytes`);
  if (
    typeof o.publicKeyKeccak256 === "string" &&
    keccak256(publicKey).toLowerCase() !== o.publicKeyKeccak256.toLowerCase()
  ) {
    throw new Error("agent-public.json: publicKeyKeccak256 does not match publicKey");
  }
  const address = (
    typeof o.address === "string"
      ? o.address
      : typeof o.agentAddress === "string"
        ? o.agentAddress
        : undefined
  ) as Address | undefined;
  return { alg: o.alg, publicKey, address };
}

export const SEPOLIA_RPC = process.env.NEXT_PUBLIC_SEPOLIA_RPC_URL || undefined;

export async function loadAgentKey(name: string | null): Promise<AgentKey> {
  let note = "ENS name not set";
  if (name) {
    try {
      const p = await resolveAgent(name, { client: sepoliaClient(SEPOLIA_RPC) });
      if (p.pqKey)
        return { ...p.pqKey, source: "ens", address: p.addrHedera ?? p.addr60 ?? undefined };
      note = p.resolver ? "ENS name has no pq-key record" : "ENS name not resolved";
    } catch (e) {
      note = `ENS lookup failed: ${(e instanceof Error ? e.message : String(e)).split("\n")[0].slice(0, 120)}`;
    }
  }
  const res = await fetch("/agent-public.json", { headers: { accept: "application/json" } });
  if (!res.ok)
    throw new Error(`No key on ENS (${note}) and /agent-public.json returned HTTP ${res.status}`);
  return { ...parseSiteKey(await res.json()), source: "site", note };
}
