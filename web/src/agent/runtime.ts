/**
 * Builds the real tick dependencies from environment variables. Server / script only.
 * Never logs secret values; errors name the missing variable only.
 */
import { getAddress, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { fromBase64, PQ_SIZES } from "../lib/pq";
import { signRecord } from "../lib/records";
import { addresses, poolFee } from "../lib/chain/addresses";
import { resolveAccountId } from "../lib/chain/hedera";
import { vaultActor } from "./act";
import { claudeModel } from "./decide";
import { chainlinkReader, publicClient, quote, readMarket, readVault } from "./feeds";
import { submitEnvelope } from "./hcs";
import { readEnvelopes } from "./hcs-read";
import type { TickDeps } from "./tick";

export class ConfigError extends Error {
  override name = "ConfigError";
}

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new ConfigError(`missing env ${name}`);
  return v;
}

export function topicId(): string {
  return need("HCS_TOPIC_ID");
}

export function vaultAddress(): Address {
  return getAddress(need("VAULT_ADDRESS"));
}

function agentPrivateKey(): Hex {
  const k = need("AGENT_ECDSA_PRIVATE_KEY");
  const hex = (k.startsWith("0x") ? k : `0x${k}`) as Hex;
  if (!/^0x[0-9a-fA-F]{64}$/.test(hex))
    throw new ConfigError("AGENT_ECDSA_PRIVATE_KEY must be 32 bytes hex");
  return hex;
}

let operatorIdCache: string | undefined;
async function operatorId(pk: Hex): Promise<string> {
  if (process.env.HEDERA_OPERATOR_ID) return process.env.HEDERA_OPERATOR_ID;
  operatorIdCache ??= await resolveAccountId(privateKeyToAccount(pk).address);
  return operatorIdCache;
}

export async function buildTickDeps(): Promise<TickDeps> {
  const client = publicClient();
  const a = addresses();
  const fee = poolFee();
  const pk = agentPrivateKey();
  const vault = vaultAddress();
  const topic = topicId();
  const agentName = need("AGENT_ENS_NAME");
  const sk = fromBase64(need("AGENT_MLDSA_SECRET_KEY"));
  if (sk.length !== PQ_SIZES["ML-DSA-65"].secretKey)
    throw new ConfigError("AGENT_MLDSA_SECRET_KEY is not an ML-DSA-65 secret key");
  const opId = await operatorId(pk);
  const nowSec = () => Math.floor(Date.now() / 1000);
  return {
    agentName,
    usdc: a.usdc,
    fee,
    nowSec,
    feeds: {
      readMarket: () =>
        readMarket(chainlinkReader(client, a.chainlinkHbarUsd), {
          nowSec: nowSec(),
          feed: a.chainlinkHbarUsd,
        }),
      readVault: () => readVault(client, vault, { usdc: a.usdc, nowSec: nowSec() }),
      quote: (args) => quote(client, args),
    },
    model: claudeModel(),
    hcs: {
      readLatest: (n) => readEnvelopes(topic, { order: "desc", limit: n }),
      submit: (env) =>
        submitEnvelope({ operatorId: opId, operatorKeyHex: pk, topicId: topic }, env),
    },
    act: vaultActor({ client, vault, privateKey: pk }),
    sign: (record) => signRecord(record, "ML-DSA-65", sk),
  };
}
