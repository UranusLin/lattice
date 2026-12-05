import { Suspense } from "react";
import { Dashboard } from "../components/Dashboard";
import { TopBar } from "../components/TopBar";

export default function Home() {
  // The dashboard reads ?name= (any agent's ENS name), so it renders behind a Suspense boundary.
  return (
    <Suspense
      fallback={
        <>
          <TopBar current="vault" />
          <main id="main" className="shell">
            <div className="loading" style={{ marginTop: 48 }}>
              Loading…
            </div>
          </main>
        </>
      }
    >
      <Dashboard />
    </Suspense>
  );
}
