"use client";
import { useCallback, useEffect, useRef, useState } from "react";

export type PollState<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
  /** Unix ms of the last successful load. */
  updatedAt: number | null;
  refresh: () => void;
};

/**
 * Runs `load` now and every `intervalMs` while the tab is visible. Keeps the last good data on error.
 * `key` changes restart the poll (and clear data). `load` = null disables it.
 */
export function usePoll<T>(
  load: ((signal: AbortSignal) => Promise<T>) | null,
  intervalMs: number,
  key: string,
): PollState<T> {
  const [state, setState] = useState<Omit<PollState<T>, "refresh">>({
    data: null,
    error: null,
    loading: !!load,
    updatedAt: null,
  });
  const loadRef = useRef(load);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    if (!loadRef.current) return;
    let alive = true;
    let timer: number | undefined;
    let ctrl: AbortController | null = null;
    const run = async () => {
      const fn = loadRef.current;
      if (!fn) return;
      ctrl?.abort();
      ctrl = new AbortController();
      setState((s) => ({ ...s, loading: true }));
      try {
        const data = await fn(ctrl.signal);
        if (alive) setState({ data, error: null, loading: false, updatedAt: Date.now() });
      } catch (e) {
        if (!alive || ctrl.signal.aborted) return;
        setState((s) => ({
          ...s,
          error: e instanceof Error ? e.message.split("\n")[0] : String(e),
          loading: false,
        }));
      }
    };
    const schedule = () => {
      window.clearInterval(timer);
      timer = window.setInterval(() => {
        if (document.visibilityState === "visible") void run();
      }, intervalMs);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void run();
    };
    void run();
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      ctrl?.abort();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, intervalMs, nonce]);

  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  return { ...state, refresh };
}
