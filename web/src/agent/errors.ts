/**
 * Error text that is safe to put in HCS records (permanent, public) and API responses.
 *
 * viem's `message` carries `URL: …` (an RPC URL may hold an API key), the request body and call
 * arguments. We take `shortMessage` (or the first meaningful line of a plain error), drop URLs and
 * host names, collapse whitespace and cap the length.
 */
import { BaseError } from "viem";

export const SAFE_ERROR_MAX = 200;

const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi;
// Bare host names (with optional port/path), e.g. "rpc.example.com:8545/v1?key=…".
const HOST_RE =
  /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s"'<>]*)?/gi;
// Lines viem appends with request details.
const DETAIL_LINE_RE =
  /^\s*(URL|Request body|Raw Call Arguments|Request Arguments|Version|Docs|Details|Contract Call|Headers):/i;

/** Removes URLs, host names and query strings from a message. */
export function scrub(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !DETAIL_LINE_RE.test(line))
    .join(" ")
    .replace(URL_RE, "[url]")
    .replace(HOST_RE, "[host]")
    .replace(/\s+/g, " ")
    .trim();
}

function shortOf(e: unknown): string {
  if (e instanceof BaseError) {
    // The outermost shortMessage is the one meant for people; fall back down the cause chain.
    let cur: unknown = e;
    while (cur instanceof BaseError) {
      if (cur.shortMessage) return cur.shortMessage;
      cur = cur.cause;
    }
  }
  if (e instanceof Error) return e.message;
  return typeof e === "string" ? e : String(e);
}

/** Short, URL-free description of any error, at most `max` characters. */
export function safeError(e: unknown, max: number = SAFE_ERROR_MAX): string {
  const s = scrub(shortOf(e)) || "error";
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
