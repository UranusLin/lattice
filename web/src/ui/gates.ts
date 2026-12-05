/** What stands between the visitor and an owner action, in words. Pure. */

export type KeyMatch = "match" | "mismatch" | "computing" | "unknown";

export type GateInput = {
  wallet: "unknown" | "no-wallet" | "disconnected" | "connecting" | "connected";
  account: string | null;
  onHedera: boolean;
  owner: string | null;
  needsPq: boolean;
  keyStored: boolean;
  keyUnlocked: boolean;
  keyMatch: KeyMatch;
};

/** The first unmet requirement, or null when the action can go ahead. */
export function ownerGate(g: GateInput): string | null {
  if (g.wallet === "no-wallet") return "Install a browser wallet to act as the owner.";
  if (g.wallet !== "connected" || !g.account) return "Connect the owner's wallet.";
  if (!g.onHedera) return "Switch the wallet to Hedera testnet.";
  if (!g.owner) return "Reading the vault owner…";
  if (g.account.toLowerCase() !== g.owner.toLowerCase())
    return "The connected wallet is not the vault owner.";
  if (!g.needsPq) return null;
  if (!g.keyStored && !g.keyUnlocked)
    return "Import or generate the owner's post-quantum key below.";
  if (g.keyMatch === "mismatch")
    return "The post-quantum key in this browser does not control this vault.";
  if (!g.keyUnlocked) return "Unlock the owner's post-quantum key below.";
  if (g.keyMatch === "computing" || g.keyMatch === "unknown")
    return "Checking the key against the vault…";
  return null;
}
