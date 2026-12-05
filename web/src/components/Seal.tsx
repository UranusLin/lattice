/**
 * The signature seal: a 3 x 3 patch of a skewed lattice.
 * verified: every point lit and linked. failed: points in alarm red, one link cut, a cross.
 * unverified / skipped / pending: hollow points, dashed links. running: points blink in order.
 * Shape and text always carry the state; colour only reinforces it.
 */
export type SealState = "verified" | "failed" | "unverified" | "pending" | "running" | "skipped";

const LABEL: Record<SealState, string> = {
  verified: "Verified",
  failed: "Failed",
  unverified: "Unverified",
  pending: "Pending",
  running: "Checking",
  skipped: "Skipped",
};

const PTS: [number, number][] = [];
for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) PTS.push([2 + c * 6 + r * 3, 2 + r * 6]);

export function Seal({
  state,
  label,
  size = 18,
  sweep = false,
  hideLabel = false,
}: {
  state: SealState;
  label?: string;
  size?: number;
  /** Light the points up once (on first verification). */
  sweep?: boolean;
  hideLabel?: boolean;
}) {
  const text = label ?? LABEL[state];
  const lit = state === "verified" || state === "failed";
  const dashed = !lit;
  const w = (size * 26) / 16;
  return (
    <span
      className={`seal seal--${state}${sweep ? " seal--sweep" : ""}`}
      title={hideLabel ? text : undefined}
    >
      <svg width={w} height={size} viewBox="0 0 26 16" aria-hidden="true">
        <g
          stroke="currentColor"
          strokeWidth="0.9"
          strokeDasharray={dashed ? "1.4 1.6" : undefined}
          opacity={lit ? 0.55 : 0.6}
          fill="none"
        >
          {/* rows */}
          <path d="M2 2H14M5 8H17M8 14H20" />
          {/* columns (skewed) */}
          <path
            d={
              state === "failed"
                ? "M2 2L4.2 6.4M8 2L14 14M14 2L20 14"
                : "M2 2L8 14M8 2L14 14M14 2L20 14"
            }
          />
        </g>
        {PTS.map(([x, y], k) => (
          <circle
            key={k}
            cx={x}
            cy={y}
            r={lit ? 1.9 : 1.6}
            fill={lit ? "currentColor" : "var(--bg)"}
            stroke="currentColor"
            strokeWidth={lit ? 0 : 1}
            style={{ ["--k" as string]: k }}
          />
        ))}
        {state === "failed" && (
          <path
            d="M20.5 2.5l4 4m0-4l-4 4"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        )}
        {state === "verified" && (
          <path
            d="M20.6 4.6l1.6 1.6 2.8-3.4"
            stroke="currentColor"
            strokeWidth="1.6"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
      </svg>
      {hideLabel ? <span className="sr-only">{text}</span> : <span>{text}</span>}
    </span>
  );
}

export function LatticeMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={(size * 30) / 22} height={size} viewBox="0 0 30 22" aria-hidden="true">
      <g stroke="var(--accent)" strokeWidth="1" opacity=".5" fill="none">
        <path d="M2 3H18M6 11H22M10 19H26M2 3L10 19M10 3L18 19M18 3L26 19" />
      </g>
      <g fill="var(--accent)">
        {[0, 1, 2].flatMap((r) =>
          [0, 1, 2].map((c) => (
            <circle
              key={`${r}${c}`}
              cx={2 + c * 8 + r * 4}
              cy={3 + r * 8}
              r={r === 1 && c === 1 ? 2.6 : 1.8}
            />
          )),
        )}
      </g>
    </svg>
  );
}
