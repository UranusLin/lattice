/**
 * Reads agent envelopes from an HCS topic through the mirror node REST API.
 * Browser-safe: fetch only, no SDK, no Node-only imports.
 *
 * Each envelope is ~6 KB (an ML-DSA-65 signature alone is 3309 bytes), so the SDK splits it into
 * 1024-byte chunks, each its own topic message with `chunk_info`. We group chunks by
 * `chunk_info.initial_transaction_id`, concatenate the base64-decoded bytes in chunk order and
 * UTF-8 decode once.
 */
import { decodeEnvelope, type Envelope } from "../lib/records";
import { fromBase64 } from "../lib/pq";
import { mirrorUrl } from "../lib/chain/hedera";

export type MirrorMessage = {
  consensus_timestamp: string;
  message: string;
  sequence_number: number;
  payer_account_id?: string;
  chunk_info?: {
    initial_transaction_id?: {
      account_id?: string;
      nonce?: number;
      scheduled?: boolean;
      transaction_valid_start?: string;
    };
    number?: number;
    total?: number;
  } | null;
};

type MirrorPage = { messages?: MirrorMessage[]; links?: { next?: string | null } };

export type EnvelopeEntry =
  | {
      /** Sequence number of the first chunk. */
      sequenceNumber: number;
      /** Sequence number of the last chunk (use it as `afterSeq` to continue). */
      lastSequenceNumber: number;
      /** Consensus timestamp of the last chunk, "seconds.nanos". */
      consensusTimestamp: string;
      envelope: Envelope;
      error?: undefined;
    }
  | {
      sequenceNumber: number;
      lastSequenceNumber: number;
      consensusTimestamp: string;
      envelope?: undefined;
      error: string;
    };

function groupKey(m: MirrorMessage): string {
  const t = m.chunk_info?.initial_transaction_id;
  if (!t || !m.chunk_info?.total || m.chunk_info.total <= 1) return `seq:${m.sequence_number}`;
  return `${t.account_id}@${t.transaction_valid_start}#${t.nonce ?? 0}${t.scheduled ? "s" : ""}`;
}

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** How long after its newest chunk an incomplete message is treated as still arriving. */
const ARRIVING_WINDOW_S = 90;

/**
 * Turns raw mirror messages (any order) into envelope entries in sequence order.
 * Groups that are missing chunks are returned as `incomplete` so the caller can decide;
 * `readEnvelopes` fetches more before giving up on them.
 */
export function assembleMessages(messages: MirrorMessage[]): {
  entries: EnvelopeEntry[];
  incomplete: MirrorMessage[][];
} {
  const groups = new Map<string, MirrorMessage[]>();
  for (const m of [...messages].sort((a, b) => a.sequence_number - b.sequence_number)) {
    const k = groupKey(m);
    const g = groups.get(k);
    if (g) {
      if (!g.some((x) => x.sequence_number === m.sequence_number)) g.push(m);
    } else groups.set(k, [m]);
  }
  const entries: EnvelopeEntry[] = [];
  const incomplete: MirrorMessage[][] = [];
  for (const g of groups.values()) {
    const total = g[0].chunk_info?.total ?? 1;
    const first = g[0];
    const last = g[g.length - 1];
    const base = {
      sequenceNumber: first.sequence_number,
      lastSequenceNumber: last.sequence_number,
      consensusTimestamp: last.consensus_timestamp,
    };
    if (total > 1) {
      const numbers = new Set(g.map((m) => m.chunk_info?.number));
      let complete = true;
      for (let i = 1; i <= total; i++) if (!numbers.has(i)) complete = false;
      if (!complete) {
        incomplete.push(g);
        continue;
      }
    }
    const ordered =
      total > 1
        ? [...g].sort((a, b) => (a.chunk_info?.number ?? 0) - (b.chunk_info?.number ?? 0))
        : g;
    try {
      const parts = ordered.map((m) => fromBase64(m.message));
      const bytes = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let off = 0;
      for (const p of parts) {
        bytes.set(p, off);
        off += p.length;
      }
      let text: string;
      try {
        text = utf8.decode(bytes);
      } catch {
        throw new Error("message is not UTF-8");
      }
      entries.push({ ...base, envelope: decodeEnvelope(text) });
    } catch (e) {
      entries.push({ ...base, error: e instanceof Error ? e.message : String(e) });
    }
  }
  entries.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  return { entries, incomplete };
}

export type ReadOptions = {
  /** Max envelopes to return (default 50). */
  limit?: number;
  /** Only chunks with sequence number > afterSeq (ascending read). */
  afterSeq?: number;
  /** "asc" (default) reads forward from afterSeq; "desc" returns the latest `limit` envelopes. */
  order?: "asc" | "desc";
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** Safety cap on mirror pages fetched (default 20, 100 messages each). */
  maxPages?: number;
};

/**
 * Envelopes on `topicId`, in ascending sequence order. Undecodable messages come back as
 * `{ error }` entries; this function only throws on network / HTTP failures.
 */
export async function readEnvelopes(
  topicId: string,
  opts: ReadOptions = {},
): Promise<EnvelopeEntry[]> {
  const limit = opts.limit ?? 50;
  const order = opts.order ?? "asc";
  const f = opts.fetchImpl ?? fetch;
  const base = (opts.baseUrl ?? mirrorUrl()).replace(/\/+$/, "");
  const maxPages = opts.maxPages ?? 20;
  let next: string | null =
    `/api/v1/topics/${encodeURIComponent(topicId)}/messages?limit=100&order=${order}${
      opts.afterSeq !== undefined ? `&sequencenumber=gt:${opts.afterSeq}` : ""
    }`;
  const raw: MirrorMessage[] = [];
  let pages = 0;
  let result = assembleMessages([]);
  while (next && pages < maxPages) {
    const res = await f(`${base}${next}`, { headers: { accept: "application/json" } });
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`mirror node HTTP ${res.status} for topic ${topicId}`);
    const page = (await res.json()) as MirrorPage;
    raw.push(...(page.messages ?? []));
    next = page.links?.next ?? null;
    pages++;
    result = assembleMessages(raw);
    // Stop once we have enough envelopes and no group is waiting for chunks on the next page.
    const enough =
      result.entries.length > limit ||
      (result.entries.length >= limit && result.incomplete.length === 0);
    if (enough) break;
  }
  let entries = result.entries;
  // Groups still incomplete when the topic has no more pages are real gaps: report them.
  if (!next) {
    for (const g of result.incomplete) {
      // A record is submitted as several chunks over a few seconds. A group whose newest chunk
      // is very recent is still arriving, not broken: leave it out until the next read.
      const newest = Number(g[g.length - 1].consensus_timestamp.split(".")[0]);
      if (Number.isFinite(newest) && Date.now() / 1000 - newest < ARRIVING_WINDOW_S) continue;
      entries.push({
        sequenceNumber: g[0].sequence_number,
        lastSequenceNumber: g[g.length - 1].sequence_number,
        consensusTimestamp: g[g.length - 1].consensus_timestamp,
        error: `incomplete chunked message (${g.length}/${g[0].chunk_info?.total} chunks)`,
      });
    }
    entries.sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  }
  if (order === "desc") {
    // A desc read starts mid-history: the oldest group may be cut, drop incomplete ones there.
    entries = entries.slice(Math.max(0, entries.length - limit));
  } else {
    entries = entries.slice(0, limit);
  }
  return entries;
}

/** Consensus timestamp "seconds.nanos" → unix seconds. */
export function consensusSeconds(ts: string): number {
  return Number(ts.split(".")[0]);
}
