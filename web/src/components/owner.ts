import type { Address, Hex } from "viem";
import type { OwnerKeyState } from "../hooks/useOwnerKey";
import type { WalletState } from "../hooks/useWallet";
import type { OwnerFacts } from "../lib/browser/chain";
import { ownerGate, type KeyMatch } from "../ui/gates";

/** Everything an owner action needs, assembled once by the dashboard. */
export type OwnerCtx = {
  vault: Address | null;
  wallet: WalletState;
  facts: OwnerFacts | null;
  factsError: string | null;
  key: OwnerKeyState;
  keyMatch: KeyMatch;
  keyHash: Hex | null;
  /** Set when owner actions must not run at all (e.g. the state shown is for another vault). */
  blocked?: string | null;
  /** Re-read vault state and owner facts after an action. */
  refresh: () => void;
};

export function gateFor(o: OwnerCtx, needsPq: boolean): string | null {
  if (o.blocked) return o.blocked;
  return ownerGate({
    wallet: o.wallet.status,
    account: o.wallet.account,
    onHedera: o.wallet.onHedera,
    owner: o.facts?.owner ?? null,
    needsPq,
    keyStored: !!o.key.stored,
    keyUnlocked: !!o.key.unlocked,
    keyMatch: o.keyMatch,
  });
}
