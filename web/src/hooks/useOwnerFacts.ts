"use client";
import { useCallback } from "react";
import type { Address } from "viem";
import { readOwnerFacts, type OwnerFacts } from "../lib/browser/chain";
import { usePoll } from "./usePoll";

/** owner, ownerPqKey and the key store's sealed hash, read in the browser. */
export function useOwnerFacts(vault: Address | null) {
  const load = useCallback(async (): Promise<OwnerFacts> => readOwnerFacts(vault!), [vault]);
  return usePoll(vault ? load : null, 60_000, `owner|${vault}`);
}
