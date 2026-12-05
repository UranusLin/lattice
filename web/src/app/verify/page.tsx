import type { Metadata } from "next";
import { Suspense } from "react";
import { TopBar } from "../../components/TopBar";
import { VerifyView } from "../../components/VerifyView";

export const metadata: Metadata = {
  title: "Verify an agent",
  description:
    "Resolve an agent's ENS name, then verify its ML-DSA-signed decision log on Hedera in your browser.",
};

export default function VerifyPage() {
  return (
    <Suspense
      fallback={
        <>
          <TopBar current="verify" />
          <main id="main" className="shell">
            <div className="loading" style={{ marginTop: 48 }}>
              Loading…
            </div>
          </main>
        </>
      }
    >
      <VerifyView />
    </Suspense>
  );
}
