"use client";
import { useState } from "react";
import { shortHex } from "../ui/format";

/** A hash, key or address: truncated, full value on hover, one-click copy. */
export function Hex({
  value,
  head = 6,
  tail = 4,
  full = false,
  label,
}: {
  value: string;
  head?: number;
  tail?: number;
  full?: boolean;
  label?: string;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      // clipboard blocked: the value is still selectable in the title / expanded view
    }
  };
  return (
    <span className="hex">
      <span title={value} style={full ? { overflowWrap: "anywhere" } : undefined}>
        {full ? value : shortHex(value, head, tail)}
      </span>
      <button
        type="button"
        className="hex__copy"
        onClick={copy}
        aria-label={`Copy ${label ?? "value"}`}
      >
        {copied ? "Copied" : "Copy"}
      </button>
      <span className="sr-only" aria-live="polite">
        {copied ? "Copied to clipboard" : ""}
      </span>
    </span>
  );
}
