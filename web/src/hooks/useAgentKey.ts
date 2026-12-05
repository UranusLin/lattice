"use client";
import { useEffect, useState } from "react";
import { loadAgentKey, type AgentKey } from "../lib/browser/agent-key";

export type AgentKeyState = { key: AgentKey | null; error: string | null; loading: boolean };

export function useAgentKey(name: string | null): AgentKeyState {
  const [s, setS] = useState<AgentKeyState>({ key: null, error: null, loading: true });
  useEffect(() => {
    let alive = true;
    loadAgentKey(name).then(
      (key) => alive && setS({ key, error: null, loading: false }),
      (e) =>
        alive &&
        setS({ key: null, error: e instanceof Error ? e.message : String(e), loading: false }),
    );
    return () => {
      alive = false;
    };
  }, [name]);
  return s;
}
