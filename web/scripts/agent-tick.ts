/**
 * Runs one agent tick from the CLI (same code as POST /api/tick, without the rate limit).
 *
 *   pnpm tsx scripts/agent-tick.ts
 */
import { existsSync } from "node:fs";
import { buildTickDeps } from "../src/agent/runtime";
import { toJsonSafe } from "../src/agent/serialize";
import { runTick } from "../src/agent/tick";
import { hashscan } from "../src/lib/chain/hedera";

if (existsSync(".env")) process.loadEnvFile(".env");

async function main() {
  const result = await runTick(await buildTickDeps());
  if (result.status !== "done") {
    console.log(JSON.stringify(toJsonSafe(result), null, 2));
    process.exit(result.status === "hcs_failed" ? 1 : 0);
  }
  const { decision, outcome } = result;
  console.log(
    JSON.stringify(
      toJsonSafe({
        decision: {
          seq: decision.seq,
          hash: decision.hash,
          hcsSeq: decision.hcsSeq,
          decision: decision.record.decision,
        },
        outcome,
      }),
      null,
      2,
    ),
  );
  const topic = process.env.HCS_TOPIC_ID;
  if (topic) console.log(hashscan.topicMessage(topic, decision.hcsSeq));
  if (outcome.tx) console.log(hashscan.tx(outcome.tx));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
