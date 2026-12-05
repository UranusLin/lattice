import { formatAsset, type Asset } from "../ui/format";

/** An amount in human units. Compact by default; the full precision is in the tooltip, or shown with `full`. */
export function Amount({
  base,
  asset,
  full = false,
  unit = true,
}: {
  base: string | bigint;
  asset: Asset;
  full?: boolean;
  unit?: boolean;
}) {
  const f = formatAsset(base, asset);
  const shown = full ? f.full : f.short;
  return (
    <span className="num" title={`${f.full} ${asset} (${f.base} base units)`}>
      {f.truncated && !full ? "≈" : ""}
      {shown}
      {unit ? ` ${asset}` : ""}
    </span>
  );
}
