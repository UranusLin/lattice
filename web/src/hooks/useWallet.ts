"use client";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Address } from "viem";
import { HEDERA_TESTNET_CHAIN_ID } from "../lib/chain/hedera";
import {
  currentAccounts,
  currentChainId,
  injectedProvider,
  requestAccounts,
  switchToHedera,
  type Eip1193,
} from "../lib/browser/wallet";
import { describeError } from "../ui/errors";

export type WalletState = {
  /** "unknown" until mounted. */
  status: "unknown" | "no-wallet" | "disconnected" | "connecting" | "connected";
  provider: Eip1193 | null;
  account: Address | null;
  chainId: number | null;
  onHedera: boolean;
  error: string | null;
  connect: () => Promise<void>;
  switchChain: () => Promise<void>;
};

const noop = () => () => {};

export function useWallet(): WalletState {
  // undefined on the server and during hydration, then the injected provider or null.
  const provider = useSyncExternalStore<Eip1193 | null | undefined>(
    noop,
    injectedProvider,
    () => undefined,
  );
  const [connStatus, setStatus] = useState<"unknown" | "disconnected" | "connecting" | "connected">(
    "unknown",
  );
  const [account, setAccount] = useState<Address | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const p = provider;
    if (!p) return;
    let alive = true;
    const onAccounts = (...args: unknown[]) => {
      const list = Array.isArray(args[0]) ? (args[0] as string[]) : [];
      setAccount(list[0] ? (list[0] as Address) : null);
      setStatus(list[0] ? "connected" : "disconnected");
    };
    const onChain = (...args: unknown[]) =>
      setChainId(typeof args[0] === "string" ? Number.parseInt(args[0], 16) : null);
    Promise.all([currentAccounts(p), currentChainId(p)])
      .then(([accs, id]) => {
        if (!alive) return;
        setAccount(accs[0] ?? null);
        setChainId(id);
        setStatus(accs[0] ? "connected" : "disconnected");
      })
      .catch(() => alive && setStatus("disconnected"));
    p.on?.("accountsChanged", onAccounts);
    p.on?.("chainChanged", onChain);
    return () => {
      alive = false;
      p.removeListener?.("accountsChanged", onAccounts);
      p.removeListener?.("chainChanged", onChain);
    };
  }, [provider]);

  const status: WalletState["status"] =
    provider === undefined ? "unknown" : provider === null ? "no-wallet" : connStatus;

  const connect = useCallback(async () => {
    if (!provider) return;
    setError(null);
    setStatus("connecting");
    try {
      const accs = await requestAccounts(provider);
      setAccount(accs[0] ?? null);
      setChainId(await currentChainId(provider));
      setStatus(accs[0] ? "connected" : "disconnected");
    } catch (e) {
      setError(describeError(e));
      setStatus("disconnected");
    }
  }, [provider]);

  const switchChain = useCallback(async () => {
    if (!provider) return;
    setError(null);
    try {
      await switchToHedera(provider);
      setChainId(await currentChainId(provider));
    } catch (e) {
      setError(describeError(e));
    }
  }, [provider]);

  return {
    status,
    provider: provider ?? null,
    account,
    chainId,
    onHedera: chainId === HEDERA_TESTNET_CHAIN_ID,
    error,
    connect,
    switchChain,
  };
}
