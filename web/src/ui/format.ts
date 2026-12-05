/**
 * Display formatting. Money is bigint end to end: no float ever touches an amount.
 * HBAR is tinybars (8 decimals), USDC is 6-decimal base units.
 */

export type Asset = "HBAR" | "USDC";

export const ASSET_DECIMALS: Readonly<Record<Asset, number>> = { HBAR: 8, USDC: 6 };

/** Decimals shown in compact form; the full value is always available too. */
const SHORT_FRACTION: Readonly<Record<Asset, number>> = { HBAR: 4, USDC: 2 };

const INT_RE = /^-?\d+$/;

/** Parses a bigint that arrived as a decimal string (all bigints from /api/state do). */
export function toBigInt(v: string | number | bigint): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new Error(`not a safe integer: ${v}`);
    return BigInt(v);
  }
  if (!INT_RE.test(v)) throw new Error(`not an integer string: ${v}`);
  return BigInt(v);
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/**
 * Fixed-point string of `amount` with `decimals` places.
 * `maxFraction` truncates (never rounds) the fraction; trailing zeros are trimmed unless `minFraction` keeps them.
 */
export function formatUnits(
  amount: bigint,
  decimals: number,
  opts: { maxFraction?: number; minFraction?: number; group?: boolean } = {},
): string {
  const neg = amount < 0n;
  const a = neg ? -amount : amount;
  const base = 10n ** BigInt(decimals);
  const whole = (a / base).toString();
  let frac = decimals > 0 ? (a % base).toString().padStart(decimals, "0") : "";
  if (opts.maxFraction !== undefined) frac = frac.slice(0, Math.max(0, opts.maxFraction));
  frac = frac.replace(/0+$/, "");
  const min = Math.min(opts.minFraction ?? 0, opts.maxFraction ?? decimals);
  if (frac.length < min) frac = frac.padEnd(min, "0");
  const w = opts.group === false ? whole : groupThousands(whole);
  return `${neg ? "-" : ""}${w}${frac ? `.${frac}` : ""}`;
}

export type FormattedAmount = {
  /** Compact form, truncated. */
  short: string;
  /** Every decimal the unit has, trailing zeros trimmed. */
  full: string;
  /** Base units as an integer string. */
  base: string;
  /** True when `short` dropped non-zero digits. */
  truncated: boolean;
  asset: Asset;
};

export function formatAsset(amount: string | bigint, asset: Asset): FormattedAmount {
  const v = toBigInt(amount);
  const decimals = ASSET_DECIMALS[asset];
  const full = formatUnits(v, decimals);
  const short = formatUnits(v, decimals, {
    maxFraction: SHORT_FRACTION[asset],
    minFraction: asset === "USDC" ? 2 : 0,
  });
  const dropped = 10n ** BigInt(decimals - SHORT_FRACTION[asset]);
  const truncated = (v < 0n ? -v : v) % dropped !== 0n;
  return { short, full, base: v.toString(), truncated, asset };
}

/** Parses a human amount ("5", "5.25") into base units. Throws on anything else or too many decimals. */
export function parseAmount(input: string, decimals: number): bigint {
  const s = input.trim().replace(/,/g, "");
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new Error("Enter a number like 5 or 5.25.");
  const frac = m[2] ?? "";
  if (frac.length > decimals) throw new Error(`At most ${decimals} decimal places.`);
  return BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
}

/** Percentage from basis points (integer math): 300 -> "3.00 %". */
export function bpsToPercent(bps: number | bigint, fractionDigits = 2): string {
  const b = BigInt(bps);
  const scaled = b * 10n ** BigInt(fractionDigits); // percent * 10^digits * 100
  const whole = scaled / 100n;
  const s = formatUnits(whole, fractionDigits, { minFraction: fractionDigits, group: false });
  return `${s} %`;
}

/** A ratio the feeds compute as a float (volatility, trend). Not money. */
export function fractionToPercent(frac: number, digits = 2, signed = false): string {
  if (!Number.isFinite(frac)) return "n/a";
  const v = (frac * 100).toFixed(digits);
  const sign = signed && frac > 0 ? "+" : "";
  return `${sign}${v === `-${(0).toFixed(digits)}` ? (0).toFixed(digits) : v} %`;
}

/** "45 s", "4 min 12 s", "3 h 05 min", "2 d 4 h". Negative inputs are clamped to 0. */
export function formatDuration(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  if (s < 60) return `${s} s`;
  if (s < 3600) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return r ? `${m} min ${r} s` : `${m} min`;
  }
  if (s < 86400) {
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return m ? `${h} h ${String(m).padStart(2, "0")} min` : `${h} h`;
  }
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return h ? `${d} d ${h} h` : `${d} d`;
}

export function formatAge(sec: number): string {
  return sec < 5 ? "just now" : `${formatDuration(sec)} ago`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Unix seconds -> "05 Dec 05:08:06 UTC". UTC so it reads the same for everyone and in tests. */
export function formatUtc(ts: number, withYear = false): string {
  const d = new Date(ts * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const date = `${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]}${withYear ? ` ${d.getUTCFullYear()}` : ""}`;
  return `${date} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} UTC`;
}

/** 0x1234…abcd */
export function shortHex(hex: string, head = 6, tail = 4): string {
  if (!hex) return "";
  if (hex.length <= head + tail + 2) return hex;
  return `${hex.slice(0, head + 2)}…${hex.slice(-tail)}`;
}

/** Thousands-grouped integer (a byte count, a gas figure). */
export function formatInt(n: number | bigint): string {
  return groupThousands(BigInt(n).toString());
}

export type ValueSplit = {
  /** HBAR holdings valued in USDC base units at the pool price. */
  hbarInUsdc: bigint;
  totalInUsdc: bigint;
  /** HBAR share in basis points (0..10000); null when nothing is held or no price. */
  hbarBps: number | null;
};

/** Value split at the SaucerSwap pool price (USDC base units per 1 HBAR). Integer math only. */
export function valueSplit(
  hbarTinybars: bigint,
  usdc: bigint,
  usdcPerHbar: bigint | null,
): ValueSplit {
  if (usdcPerHbar === null || usdcPerHbar <= 0n)
    return { hbarInUsdc: 0n, totalInUsdc: usdc, hbarBps: null };
  const hbarInUsdc = (hbarTinybars * usdcPerHbar) / 10n ** 8n;
  const total = hbarInUsdc + usdc;
  if (total === 0n) return { hbarInUsdc, totalInUsdc: total, hbarBps: null };
  return { hbarInUsdc, totalInUsdc: total, hbarBps: Number((hbarInUsdc * 10000n) / total) };
}

/** Used / limit as basis points, clamped to 0..10000. */
export function usageBps(used: bigint, limit: bigint): number {
  if (limit <= 0n) return used > 0n ? 10000 : 0;
  const v = (used * 10000n) / limit;
  return Number(v > 10000n ? 10000n : v < 0n ? 0n : v);
}
