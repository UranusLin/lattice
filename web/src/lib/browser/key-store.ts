/**
 * IndexedDB persistence for the encrypted owner key (never localStorage, never plaintext).
 * One record under a fixed id; see key-crypto.ts for the format.
 */
import type { StoredKey } from "./key-crypto";

const DB = "lattice";
const STORE = "owner-keys";
const ID = "owner";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("This browser has no IndexedDB (private mode can disable it)."));
      return;
    }
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB open failed"));
  });
}

async function tx<T>(
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await open();
  try {
    return await new Promise<T>((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error ?? new Error("IndexedDB transaction failed"));
      t.onabort = () => reject(t.error ?? new Error("IndexedDB transaction aborted"));
    });
  } finally {
    db.close();
  }
}

export async function loadStoredKey(): Promise<StoredKey | null> {
  const v = await tx("readonly", (s) => s.get(ID) as IDBRequest<StoredKey | undefined>);
  return v ?? null;
}

export async function saveStoredKey(k: StoredKey): Promise<void> {
  await tx("readwrite", (s) => s.put(k, ID));
}

export async function deleteStoredKey(): Promise<void> {
  await tx("readwrite", (s) => s.delete(ID));
}
