/**
 * Writes agent envelopes to the HCS topic with @hiero-ledger/sdk. Server / script only.
 * The browser path is hcs-read.ts.
 */
import {
  AccountId,
  Client,
  PrivateKey,
  TopicId,
  TopicMessageSubmitTransaction,
} from "@hiero-ledger/sdk";
import { encodeEnvelope, type Envelope } from "../lib/records";

/** HCS chunk size limit (bytes). */
export const CHUNK_SIZE = 1024;
/** An envelope is ~6–8 KB; 30 chunks leaves room for large `inputs`. */
export const MAX_CHUNKS = 30;

export type HcsConfig = {
  operatorId: string;
  /** Hex secp256k1 private key (with or without 0x). */
  operatorKeyHex: string;
  topicId: string;
};

export function hederaClient(cfg: Pick<HcsConfig, "operatorId" | "operatorKeyHex">): Client {
  const client = Client.forTestnet();
  client.setOperator(
    AccountId.fromString(cfg.operatorId),
    PrivateKey.fromStringECDSA(cfg.operatorKeyHex.replace(/^0x/, "")),
  );
  return client;
}

export type SubmitResult = { sequenceNumber: number; transactionId: string; chunks: number };

/**
 * Submits one envelope (chunked by the SDK) and waits for every chunk's receipt, so the record
 * counts as written only when all chunks reached consensus. `sequenceNumber` is the first chunk's.
 */
export async function submitEnvelope(cfg: HcsConfig, envelope: Envelope): Promise<SubmitResult> {
  const message = new TextEncoder().encode(encodeEnvelope(envelope));
  if (message.length > CHUNK_SIZE * MAX_CHUNKS) {
    throw new Error(`envelope is ${message.length} bytes, above ${CHUNK_SIZE * MAX_CHUNKS}`);
  }
  const client = hederaClient(cfg);
  try {
    const tx = new TopicMessageSubmitTransaction()
      .setTopicId(TopicId.fromString(cfg.topicId))
      .setMessage(message)
      .setChunkSize(CHUNK_SIZE)
      .setMaxChunks(MAX_CHUNKS);
    const responses = await tx.executeAll(client);
    if (responses.length === 0) throw new Error("HCS submit returned no responses");
    const receipts = [];
    for (const r of responses) receipts.push(await r.getReceipt(client)); // throws on a non-SUCCESS status
    const seq = receipts[0].topicSequenceNumber;
    if (seq === null) throw new Error("HCS receipt has no sequence number");
    return {
      sequenceNumber: seq.toNumber(),
      transactionId: responses[0].transactionId.toString(),
      chunks: responses.length,
    };
  } finally {
    client.close();
  }
}
