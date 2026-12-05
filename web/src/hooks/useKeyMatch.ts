"use client";
import { useEffect, useState } from "react";
import type { Hex } from "viem";
import { ownerKeyHash } from "../lib/browser/chain";
import { fromBase64, type PqAlg } from "../lib/pq";
import type { KeyMatch } from "../ui/gates";

/**
 * Compares the browser's owner public key with the hash the vault's key store was sealed with.
 * The expansion (ExpandA + NTT, ~38 KB for ML-DSA-65) runs after paint, not during render.
 */
export function useKeyMatch(
  stored: { alg: PqAlg; publicKey: string } | null | undefined,
  sealedHash: Hex | null,
): { match: KeyMatch; hash: Hex | null } {
  const [result, setResult] = useState<{ for: string; hash: Hex | null } | null>(null);
  const alg = stored?.alg;
  const pk = stored?.publicKey;
  const id = alg && pk ? `${alg}:${pk}` : null;
  useEffect(() => {
    if (!alg || !pk) return;
    const t = window.setTimeout(() => {
      let hash: Hex | null = null;
      try {
        hash = ownerKeyHash(alg, fromBase64(pk));
      } catch {
        hash = null;
      }
      setResult({ for: `${alg}:${pk}`, hash });
    }, 30);
    return () => window.clearTimeout(t);
  }, [alg, pk]);

  if (!id) return { match: "unknown", hash: null };
  if (!result || result.for !== id) return { match: "computing", hash: null };
  if (!result.hash) return { match: "mismatch", hash: null };
  if (!sealedHash) return { match: "unknown", hash: result.hash };
  return {
    match: result.hash.toLowerCase() === sealedHash.toLowerCase() ? "match" : "mismatch",
    hash: result.hash,
  };
}
