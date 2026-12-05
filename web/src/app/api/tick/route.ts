/**
 * POST /api/tick — runs one agent tick.
 *
 * Auth: `authorization: Bearer <TICK_SECRET>` (scheduler), or unauthenticated "run now" limited to
 * one run per 10 minutes globally. With no database, the limit is derived from the consensus time
 * of the latest message on the agent's HCS topic.
 */
import { timingSafeEqual } from "node:crypto";
import { ConfigError, buildTickDeps, topicId } from "../../../agent/runtime";
import { consensusSeconds, readEnvelopes } from "../../../agent/hcs-read";
import { runTick } from "../../../agent/tick";
import { toJsonSafe } from "../../../agent/serialize";

export const maxDuration = 120;

const MANUAL_INTERVAL_SEC = 10 * 60;
/** Backstop for when nothing reached the topic (empty topic, HCS down): per-instance only. */
let lastManualAt = 0;

function limited(age: number): Response {
  const retryAfter = MANUAL_INTERVAL_SEC - age;
  return Response.json(
    {
      status: "rate_limited",
      message: `the agent last ran ${age}s ago; manual runs are limited to one per 10 minutes`,
      retryAfter,
    },
    { status: 429, headers: { "retry-after": String(retryAfter) } },
  );
}

function bearerOk(header: string | null): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const a = Buffer.from(header.slice("Bearer ".length));
  // TICK_SECRET for any scheduler; CRON_SECRET is what Vercel Cron sends. Unset → that path is disabled.
  return [process.env.TICK_SECRET, process.env.CRON_SECRET].some((secret) => {
    if (!secret) return false;
    const b = Buffer.from(secret);
    return a.length === b.length && timingSafeEqual(a, b);
  });
}

/** Vercel Cron issues GET requests; only the bearer-authenticated scheduler may use GET. */
export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization")))
    return Response.json({ status: "unauthorized" }, { status: 401 });
  return handle(true);
}

export async function POST(request: Request) {
  return handle(bearerOk(request.headers.get("authorization")));
}

async function handle(scheduled: boolean): Promise<Response> {
  try {
    if (!scheduled) {
      const nowSec = Math.floor(Date.now() / 1000);
      if (nowSec - lastManualAt < MANUAL_INTERVAL_SEC) return limited(nowSec - lastManualAt);
      const latest = await readEnvelopes(topicId(), { order: "desc", limit: 1 });
      const last = latest[latest.length - 1];
      if (last) {
        const age = nowSec - consensusSeconds(last.consensusTimestamp);
        if (age < MANUAL_INTERVAL_SEC) return limited(age);
      }
      lastManualAt = nowSec;
    }
    const deps = await buildTickDeps();
    const result = await runTick(deps);
    const code =
      result.status === "done"
        ? 200
        : result.status === "hcs_failed" || result.status === "read_failed"
          ? 502
          : 409;
    if (result.status !== "done") return Response.json(toJsonSafe(result), { status: code });
    // Summaries only: the full inputs are on HCS.
    return Response.json(
      toJsonSafe({
        status: result.status,
        trigger: scheduled ? "schedule" : "manual",
        decision: {
          seq: result.decision.seq,
          hash: result.decision.hash,
          hcsSeq: result.decision.hcsSeq,
          decision: result.decision.record.decision,
        },
        outcome: result.outcome,
      }),
    );
  } catch (e) {
    if (e instanceof ConfigError)
      return Response.json({ status: "error", message: e.message }, { status: 503 });
    console.error("tick failed", e instanceof Error ? e.message : e);
    return Response.json(
      { status: "error", message: e instanceof Error ? e.message.slice(0, 300) : "tick failed" },
      { status: 500 },
    );
  }
}
