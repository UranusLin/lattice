"use client";
import { useCallback } from "react";
import { parseState, type DashboardState } from "../ui/state";
import { usePoll } from "./usePoll";

async function loadState(vault: string | null, signal: AbortSignal): Promise<DashboardState> {
  // The server may serve only its configured vault and ignore `vault`; the caller compares.
  const url = vault ? `/api/state?vault=${encodeURIComponent(vault)}` : "/api/state";
  const res = await fetch(url, { signal, cache: "no-store" });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // fall through
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string"
        ? (body as { error: string }).error
        : `HTTP ${res.status}`;
    throw new Error(`The vault state could not be read: ${msg}`);
  }
  return parseState(body);
}

/** `/api/state` for `vault` (the one the agent's name publishes). Waits until `ready`. */
export function useDashboardState(vault: string | null, ready: boolean) {
  const load = useCallback((signal: AbortSignal) => loadState(vault, signal), [vault]);
  return usePoll(ready ? load : null, 15_000, `state|${vault}|${ready}`);
}
