"use client";
import type { WalletState } from "../hooks/useWallet";
import { shortHex } from "../ui/format";

export function WalletButton({ w }: { w: WalletState }) {
  if (w.status === "unknown")
    return (
      <span className="btn btn--ghost btn--sm" aria-hidden="true" style={{ visibility: "hidden" }}>
        Wallet
      </span>
    );
  if (w.status === "no-wallet") {
    return (
      <span
        className="fine"
        title="Install a browser wallet such as MetaMask to approve proposals. Reading needs no wallet."
      >
        No wallet found
      </span>
    );
  }
  if (w.status !== "connected" || !w.account) {
    return (
      <button
        type="button"
        className="btn btn--sm"
        onClick={w.connect}
        disabled={w.status === "connecting"}
      >
        {w.status === "connecting" ? "Connecting…" : "Connect wallet"}
      </button>
    );
  }
  if (!w.onHedera) {
    return (
      <button
        type="button"
        className="btn btn--sm btn--danger"
        onClick={w.switchChain}
        title={`Wallet is on chain ${w.chainId ?? "?"}`}
      >
        Switch to Hedera testnet
      </button>
    );
  }
  return (
    <span className="netbadge" title={w.account}>
      <i
        aria-hidden="true"
        style={{ background: "var(--accent)", boxShadow: "0 0 0 3px var(--accent-wash)" }}
      />
      {shortHex(w.account, 4, 4)}
    </span>
  );
}
