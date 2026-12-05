import Link from "next/link";
import type { ReactNode } from "react";
import { LatticeMark } from "./Seal";

export const AGENT_ENS_NAME = process.env.NEXT_PUBLIC_AGENT_ENS_NAME || null;

export function TopBar({
  current,
  right,
  name,
}: {
  current: "vault" | "verify";
  right?: ReactNode;
  /** The agent name this page is about; defaults to the configured one. */
  name?: string | null;
}) {
  const shown = name ?? AGENT_ENS_NAME;
  return (
    <header className="topbar">
      <div className="topbar__in">
        <Link href="/" className="brand" aria-label="Lattice, home">
          <LatticeMark />
          Lattice
        </Link>
        <div className="topbar__name">
          <span className="label">Agent</span>
          <span className="mono">{shown ?? "no ENS name configured"}</span>
        </div>
        <span
          className="netbadge"
          title="Vault and log live on Hedera testnet (chain 296); the agent's name lives on Sepolia ENS"
        >
          <i aria-hidden="true" />
          Hedera testnet · 296
        </span>
        <nav className="nav" aria-label="Main">
          <Link href="/" aria-current={current === "vault" ? "page" : undefined}>
            Vault
          </Link>
          <Link href="/verify" aria-current={current === "verify" ? "page" : undefined}>
            Verify
          </Link>
        </nav>
        {right}
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer className="foot">
      <span>Hedera testnet. Test funds only.</span>
      <span>Agent records: ML-DSA-65 (FIPS 204), checked in your browser.</span>
      <span>Owner approvals: ML-DSA-65, checked by the vault contract.</span>
      <span>Hedera transactions themselves are still signed with ECDSA.</span>
    </footer>
  );
}
