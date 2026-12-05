/**
 * Creates the agent's HCS topic: submit key = the agent's ECDSA key (only the agent can write),
 * no admin key (immutable), memo "lattice agent log". The agent account pays.
 * Prints the topic id; put it in HCS_TOPIC_ID.
 *
 *   pnpm tsx scripts/hcs-create-topic.ts
 */
import { existsSync } from "node:fs";
import { PrivateKey, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { privateKeyToAccount } from "viem/accounts";
import { hederaClient } from "../src/agent/hcs";
import { hashscan, resolveAccountId } from "../src/lib/chain/hedera";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main() {
  const raw = process.env.AGENT_ECDSA_PRIVATE_KEY;
  if (!raw) throw new Error("missing env AGENT_ECDSA_PRIVATE_KEY (run scripts/gen-keys.ts)");
  const keyHex = raw.replace(/^0x/, "");
  const address = privateKeyToAccount(`0x${keyHex}`).address;
  const operatorId = process.env.HEDERA_OPERATOR_ID ?? (await resolveAccountId(address));
  const client = hederaClient({ operatorId, operatorKeyHex: keyHex });
  try {
    const submitKey = PrivateKey.fromStringECDSA(keyHex).publicKey;
    const tx = await new TopicCreateTransaction()
      .setSubmitKey(submitKey)
      .setTopicMemo("lattice agent log")
      .execute(client);
    const receipt = await tx.getReceipt(client);
    const topicId = receipt.topicId?.toString();
    if (!topicId) throw new Error("receipt has no topic id");
    console.log(`operator ${operatorId} (agent ${address})`);
    console.log(`topic id: ${topicId}`);
    console.log(hashscan.topic(topicId));
    console.log(`Set HCS_TOPIC_ID=${topicId}`);
  } finally {
    client.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
