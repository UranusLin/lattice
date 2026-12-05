/**
 * Decide: build the prompt, ask Claude for a structured decision, validate it.
 *
 * The model is injected (`DecisionModel`) so tests use a fake. `validateDecision` never fixes a
 * decision: anything outside the schema, the allowlist or the balances is rejected with a reason.
 */
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { MANDATE } from "./mandate";

export const ASSETS = ["HBAR", "USDC"] as const;
export type Asset = (typeof ASSETS)[number];

/** Everything the model sees. All values are JSON-safe (strings / safe integers), so the same object
 * is written into the decision record's `inputs`. */
export type DecisionInput = {
  now: number;
  /** CAIP-10 account of the vault this decision is for: "eip155:296:0x…". */
  vault: string;
  market: {
    pair: "HBAR/USD";
    source: string;
    price: string;
    roundId: string;
    updatedAt: number;
    ageSec: number;
    stale: boolean;
    rounds: number;
    /** percent per round, e.g. "0.531" */
    volatilityPct: string;
    /** percent over the window */
    trendPct: string;
  };
  holdings: {
    /** tinybars */
    hbar: string;
    /** USDC base units (6 decimals) */
    usdc: string;
    /** USDC base units per 1 HBAR at the pool (SaucerSwap V2 quote) */
    poolUsdcPerHbar: string;
    usdcValueInTinybars: string;
    /** percent */
    hbarSharePct: string;
  };
  band: {
    regime: string;
    lowPct: string;
    centrePct: string;
    highPct: string;
    deviationPct: string;
  };
  suggestion:
    { action: "hold" } | { action: "rebalance"; sell: Asset; buy: Asset; amountIn: string };
  policy: {
    /** tinybars of HBAR value */
    maxPerTrade: string;
    dailyLimit: string;
    usedToday: string;
    remainingToday: string;
    maxSlippageBps: number;
    cooldownSec: number;
    cooldownReadyAt: number;
    paused: boolean;
    /** uint64 as a string ("no expiry" can be 2^64-1, not a safe integer) */
    agentExpiry: string;
    /** Sell-side caps on USDC, in USDC base units (6 decimals), enforced by the vault. */
    usdcAllowed: boolean;
    usdcMaxInPerTrade: string;
    usdcDailyInLimit: string;
    usdcUsedToday: string;
    usdcRemainingToday: string;
    /** SaucerSwap pool fee the vault pins for USDC trades. */
    poolFee: number;
  };
  recent: Array<{ ts: number; action: string; summary: string; status?: string }>;
};

export interface DecisionModel {
  /** Returns the model's raw structured output (unvalidated). */
  decide(input: DecisionInput): Promise<unknown>;
}

// ---------------------------------------------------------------- schema + validation

export const decisionSchema = z
  .object({
    action: z.enum(["hold", "rebalance"]),
    sell: z.enum(ASSETS),
    buy: z.enum(ASSETS),
    amountIn: z.string().regex(/^[0-9]{1,78}$/, "amountIn must be a decimal integer string"),
    rationale: z.string().min(1).max(400),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type Decision = z.infer<typeof decisionSchema>;

/** JSON schema sent to the API (structured outputs). Bounds are enforced by zod, not here. */
export const DECISION_JSON_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["action", "sell", "buy", "amountIn", "rationale", "confidence"],
  properties: {
    action: {
      type: "string",
      enum: ["hold", "rebalance"],
      description: "hold, or rebalance through one swap",
    },
    sell: {
      type: "string",
      enum: [...ASSETS],
      description: "asset to sell (for hold: the asset you would sell)",
    },
    buy: { type: "string", enum: [...ASSETS], description: "asset to buy; must differ from sell" },
    amountIn: {
      type: "string",
      description:
        'amount of the sold asset in its smallest unit as a decimal integer string (HBAR: tinybars, 8 decimals; USDC: 6 decimals). "0" for hold.',
    },
    rationale: {
      type: "string",
      description: "one or two sentences, at most 400 characters, checkable against the numbers",
    },
    confidence: { type: "number", description: "0 to 1" },
  },
} as const;

export type ValidationResult = { ok: true; decision: Decision } | { ok: false; reason: string };

export function validateDecision(
  raw: unknown,
  ctx: { balances: Record<Asset, bigint>; allowlist?: readonly Asset[] },
): ValidationResult {
  const parsed = decisionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason: `schema: ${issue.path.join(".") || "(root)"}: ${issue.message}`.slice(0, 300),
    };
  }
  const d = parsed.data;
  if (d.action === "hold") return { ok: true, decision: d };
  const allow = ctx.allowlist ?? ASSETS;
  if (!allow.includes(d.sell) || !allow.includes(d.buy))
    return { ok: false, reason: "asset not in allowlist" };
  if (d.sell === d.buy) return { ok: false, reason: "sell and buy are the same asset" };
  const amount = BigInt(d.amountIn);
  if (amount <= 0n) return { ok: false, reason: "amountIn must be greater than zero" };
  const bal = ctx.balances[d.sell];
  if (amount > bal)
    return { ok: false, reason: `amountIn ${amount} exceeds ${d.sell} balance ${bal}` };
  return { ok: true, decision: d };
}

// ---------------------------------------------------------------- prompt

export const SYSTEM_PROMPT = `${MANDATE}

Answer with a single JSON object matching the given schema and nothing else. Amounts are integer
strings in the smallest unit of the sold asset. Your decision is checked by code and by the vault
contract; a malformed or over-balance decision is rejected and recorded as invalid, not corrected.`;

export function buildUserPrompt(input: DecisionInput): string {
  return `Current state (JSON). HBAR amounts are tinybars (1 HBAR = 100000000), USDC amounts are 6-decimal base units, limits are tinybars of HBAR value.

${JSON.stringify(input, null, 2)}

Decide now.`;
}

// ---------------------------------------------------------------- Claude

export const DEFAULT_MODEL = "claude-sonnet-5-5";

export type ModelError = { modelError: string };

/**
 * Claude via the Messages API with structured outputs (`output_config.format`). Forced tool choice is
 * not used: current models (Sonnet 5.5, Opus 5.5) reject `tool_choice: {type: "tool"}` with a 400.
 * Server-side refusal fallback is enabled (`fallbacks: "default"`).
 */
export function claudeModel(
  opts: { apiKey?: string; model?: string; client?: Anthropic } = {},
): DecisionModel {
  const client = opts.client ?? new Anthropic(opts.apiKey ? { apiKey: opts.apiKey } : {});
  const model = opts.model ?? process.env.ANTHROPIC_MODEL ?? DEFAULT_MODEL;
  return {
    async decide(input) {
      const res = await client.beta.messages.create(
        {
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: {
            effort: "medium",
            format: { type: "json_schema", schema: DECISION_JSON_SCHEMA },
          },
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: buildUserPrompt(input) }],
        },
        { timeout: 60_000, maxRetries: 1 },
      ); // must finish inside the route's 120 s budget
      if (res.stop_reason === "refusal")
        return { modelError: "model refused" } satisfies ModelError;
      if (res.stop_reason === "max_tokens")
        return { modelError: "model hit max_tokens" } satisfies ModelError;
      const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return { modelError: "model output is not JSON" } satisfies ModelError;
      }
    },
  };
}
