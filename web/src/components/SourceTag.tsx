import type { Sourced } from "../ui/config";

/** "key from ENS" (accent) or "key from site config (ENS name not resolved)" (neutral). */
export function SourceTag({ what, s }: { what: string; s: Sourced<unknown> | null }) {
  if (!s) return <span className="tag tag--alarm">no {what}</span>;
  if (s.source === "ens") return <span className="tag tag--ens">{what} from ENS</span>;
  return (
    <span className="tag" title={s.note}>
      {what} from site config ({s.note ?? "ENS not used"})
    </span>
  );
}
