"use client";
/**
 * Owner ML-DSA key: encrypted copy in IndexedDB, decrypted copy in module memory only (survives
 * client-side navigation, gone on reload). A tiny external store so every panel sees the same state.
 */
import { useSyncExternalStore } from "react";
import { decryptKey, encryptKey, type OwnerKey, type StoredKey } from "../lib/browser/key-crypto";
import { deleteStoredKey, loadStoredKey, saveStoredKey } from "../lib/browser/key-store";

export type OwnerKeyState = {
  /** undefined while loading from IndexedDB. */
  stored: StoredKey | null | undefined;
  unlocked: OwnerKey | null;
  error: string | null;
};

let state: OwnerKeyState = { stored: undefined, unlocked: null, error: null };
const listeners = new Set<() => void>();
let loading = false;

function set(patch: Partial<OwnerKeyState>) {
  state = { ...state, ...patch };
  for (const l of listeners) l();
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (state.stored === undefined && !loading) {
    loading = true;
    loadStoredKey().then(
      (stored) => set({ stored }),
      (e) => set({ stored: null, error: e instanceof Error ? e.message : String(e) }),
    );
  }
  return () => listeners.delete(fn);
}

const SERVER: OwnerKeyState = { stored: undefined, unlocked: null, error: null };

export const ownerKeyActions = {
  /** Encrypts and stores `key`, replacing any stored key, and keeps it unlocked. */
  async save(key: OwnerKey, passphrase: string) {
    const stored = await encryptKey(key, passphrase);
    await saveStoredKey(stored);
    set({ stored, unlocked: key, error: null });
  },
  async unlock(passphrase: string) {
    if (!state.stored) throw new Error("No key is stored in this browser.");
    const key = await decryptKey(state.stored, passphrase);
    set({ unlocked: key, error: null });
  },
  lock() {
    state.unlocked?.secretKey.fill(0);
    set({ unlocked: null });
  },
  async remove() {
    await deleteStoredKey();
    state.unlocked?.secretKey.fill(0);
    set({ stored: null, unlocked: null });
  },
};

export function useOwnerKey(): OwnerKeyState {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => SERVER,
  );
}
