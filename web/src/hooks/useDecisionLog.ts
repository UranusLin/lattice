"use client";
import { useCallback } from "react";
import { readEnvelopes } from "../agent/hcs-read";
import { MIRROR_URL } from "../lib/browser/chain";
import {
  buildRows,
  checkEntries,
  logStats,
  type CheckedEntry,
  type LogRow,
  type LogStats,
} from "../ui/log";
import { usePoll } from "./usePoll";

export type DecisionLog = {
  checked: CheckedEntry[];
  rows: LogRow[];
  stats: LogStats;
  keyed: boolean;
};

/** Latest records on the topic, verified in this browser against `publicKey`. */
export function useDecisionLog(
  topicId: string | null,
  publicKey: Uint8Array | null,
  keyReady: boolean,
  limit = 40,
) {
  const load = useCallback(
    async (signal: AbortSignal): Promise<DecisionLog> => {
      const f: typeof fetch = (input, init) => fetch(input, { ...init, signal });
      const entries = await readEnvelopes(topicId!, {
        order: "desc",
        limit,
        fetchImpl: f,
        baseUrl: MIRROR_URL,
      });
      const checked = checkEntries(entries, publicKey);
      return { checked, rows: buildRows(checked), stats: logStats(checked), keyed: !!publicKey };
    },
    [topicId, publicKey, limit],
  );
  return usePoll(
    topicId && keyReady ? load : null,
    20_000,
    `${topicId}|${publicKey?.length ?? 0}|${keyReady}`,
  );
}
