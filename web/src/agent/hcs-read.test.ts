import { describe, expect, it } from "vitest";
import { generateKey, toBase64 } from "../lib/pq";
import { encodeEnvelope, signRecord, ZERO_HASH, type AgentRecord } from "../lib/records";
import { assembleMessages, readEnvelopes, type MirrorMessage } from "./hcs-read";

const { secretKey } = generateKey("ML-DSA-65", new Uint8Array(32).fill(7));
const record: AgentRecord = {
  v: 1,
  kind: "decision",
  agent: "a.lattice.eth",
  seq: 0,
  ts: 1,
  prev: ZERO_HASH,
  decision: { action: "hold" },
};
const envelopeBytes = new TextEncoder().encode(
  encodeEnvelope(signRecord(record, "ML-DSA-65", secretKey)),
);

/** Split like the SDK does: 1024-byte chunks, each its own topic message. */
function chunked(
  bytes: Uint8Array,
  firstSeq: number,
  validStart = "1700000000.000000001",
): MirrorMessage[] {
  const total = Math.ceil(bytes.length / 1024);
  return Array.from({ length: total }, (_, i) => ({
    consensus_timestamp: `17000000${String(firstSeq + i).padStart(2, "0")}.000000000`,
    sequence_number: firstSeq + i,
    message: toBase64(bytes.subarray(i * 1024, (i + 1) * 1024)),
    chunk_info: {
      initial_transaction_id: {
        account_id: "0.0.42",
        nonce: 0,
        scheduled: false,
        transaction_valid_start: validStart,
      },
      number: i + 1,
      total,
    },
  }));
}

function single(seq: number, text: string): MirrorMessage {
  return {
    consensus_timestamp: `1700000${seq}.0`,
    sequence_number: seq,
    message: toBase64(new TextEncoder().encode(text)),
    chunk_info: {
      initial_transaction_id: { account_id: "0.0.42", transaction_valid_start: `${seq}.0` },
      number: 1,
      total: 1,
    },
  };
}

describe("assembleMessages", () => {
  it("reassembles a chunked envelope regardless of arrival order", () => {
    const msgs = chunked(envelopeBytes, 10);
    expect(msgs.length).toBeGreaterThan(4); // the signature alone is 3309 bytes
    const { entries, incomplete } = assembleMessages([...msgs].reverse());
    expect(incomplete).toEqual([]);
    expect(entries).toHaveLength(1);
    expect(entries[0].envelope?.r).toEqual(record);
    expect(entries[0].sequenceNumber).toBe(10);
    expect(entries[0].lastSequenceNumber).toBe(10 + msgs.length - 1);
  });

  it("keeps a group with a missing chunk aside as incomplete", () => {
    const msgs = chunked(envelopeBytes, 10);
    const { entries, incomplete } = assembleMessages(
      msgs.filter((m) => m.chunk_info?.number !== 2),
    );
    expect(entries).toEqual([]);
    expect(incomplete).toHaveLength(1);
  });

  it("turns bad messages into error entries, in sequence order, without throwing", () => {
    const msgs = [
      single(1, "not json"),
      ...chunked(envelopeBytes, 2, "1700000000.5"),
      single(50, JSON.stringify({ r: record, alg: "ML-DSA-65" })),
      { ...single(51, "x"), message: "@@@" },
      single(52, ""),
      { ...single(53, "x"), message: toBase64(new Uint8Array([0xff, 0xfe])) },
    ];
    const { entries } = assembleMessages(msgs);
    expect(entries.map((e) => e.sequenceNumber)).toEqual([1, 2, 50, 51, 52, 53]);
    expect(entries[0].error).toBeDefined();
    expect(entries[1].envelope).toBeDefined();
    expect(entries.slice(2).every((e) => e.error)).toBe(true);
    expect(entries[5].error).toMatch(/UTF-8/);
  });

  it("treats messages without chunk_info as single messages", () => {
    const m = single(5, encodeEnvelope(signRecord(record, "ML-DSA-65", secretKey)));
    delete m.chunk_info;
    expect(assembleMessages([m]).entries[0].envelope).toBeDefined();
  });
});

describe("readEnvelopes", () => {
  it("follows links.next until a chunk group split across pages is complete", async () => {
    const msgs = chunked(envelopeBytes, 1);
    const pages = [msgs.slice(0, 3), msgs.slice(3)];
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const i = urls.length - 1;
      return new Response(
        JSON.stringify({
          messages: pages[i],
          links: { next: i === 0 ? "/api/v1/next-page" : null },
        }),
      );
    }) as unknown as typeof fetch;
    const out = await readEnvelopes("0.0.7", {
      fetchImpl,
      baseUrl: "https://mirror.test",
      limit: 1,
    });
    expect(urls).toEqual([
      "https://mirror.test/api/v1/topics/0.0.7/messages?limit=100&order=asc",
      "https://mirror.test/api/v1/next-page",
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].envelope?.r.seq).toBe(0);
  });

  it("reports a group still incomplete at the end of the topic", async () => {
    const msgs = chunked(envelopeBytes, 1).slice(0, 2);
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ messages: msgs, links: { next: null } }),
      )) as unknown as typeof fetch;
    const out = await readEnvelopes("0.0.7", { fetchImpl, baseUrl: "https://m" });
    expect(out).toHaveLength(1);
    expect(out[0].error).toMatch(/incomplete/);
  });

  it("desc: returns the latest `limit` envelopes ascending and drops a group cut at the old edge", async () => {
    const a = chunked(envelopeBytes, 1, "1.0");
    const b = chunked(envelopeBytes, 1 + a.length, "2.0");
    const c = chunked(envelopeBytes, 1 + 2 * a.length, "3.0");
    const all = [...a, ...b, ...c].reverse(); // desc
    const page = all.slice(0, a.length * 2 + 1); // c, b and one chunk of a
    const fetchImpl = (async (url: string) =>
      new Response(
        JSON.stringify({
          messages: url.includes("order=desc") ? page : [],
          links: { next: "/more" },
        }),
      )) as unknown as typeof fetch;
    const out = await readEnvelopes("0.0.7", {
      fetchImpl,
      baseUrl: "https://m",
      order: "desc",
      limit: 2,
    });
    expect(out.map((e) => e.sequenceNumber)).toEqual([b[0].sequence_number, c[0].sequence_number]);
  });

  it("passes afterSeq and returns [] for an unknown topic", async () => {
    let seen = "";
    const fetchImpl = (async (url: string) => {
      seen = url;
      return new Response("{}", { status: 404 });
    }) as unknown as typeof fetch;
    expect(await readEnvelopes("0.0.9", { fetchImpl, baseUrl: "https://m", afterSeq: 41 })).toEqual(
      [],
    );
    expect(seen).toContain("sequencenumber=gt:41");
  });

  it("throws on HTTP errors", async () => {
    const fetchImpl = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    await expect(readEnvelopes("0.0.9", { fetchImpl, baseUrl: "https://m" })).rejects.toThrow(
      /HTTP 500/,
    );
  });
});
