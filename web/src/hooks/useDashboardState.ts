"use client";
import { parseState, type DashboardState } from "../ui/state";
import { usePoll } from "./usePoll";

async function loadState(signal: AbortSignal): Promise<DashboardState> {
  const res = await fetch("/api/state", { signal, cache: "no-store" });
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

export function useDashboardState() {
  return usePoll(loadState, 15_000, "state");
}
