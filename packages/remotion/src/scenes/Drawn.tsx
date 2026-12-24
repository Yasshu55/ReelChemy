/** Lines that look drawn by hand. `drawn` runs from 0 to 1. */

interface StrokeProps {
  path: string;
  drawn: number;
  color: string;
  width: number;
}

/** A line that grows along its path. */
export function Stroke({ path, drawn, color, width }: StrokeProps) {
  if (drawn <= 0) return null;
  return (
    <path
      d={path}
      pathLength={1}
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      // A dash as long as the whole line, pulled into view.
      strokeDasharray="1 2"
      strokeDashoffset={1 - drawn}
    />
  );
}

/** Under the end of a written run. Sizes are in units of the text. */
export function Underline({ width, drawn, color }: { width: number; drawn: number; color: string }) {
  const length = width * 86;
  return (
    <svg
      aria-hidden
      viewBox={`-4 -8 ${length + 8} 24`}
      style={{
        position: "absolute",
        right: "0.02em",
        top: "0.84em",
        width: `${(length + 8) / 100}em`,
        height: "0.24em",
        overflow: "visible",
      }}
    >
      <Stroke
        path={`M0 9 C ${length * 0.3} 1, ${length * 0.7} -3, ${length} 0`}
        drawn={drawn}
        color={color}
        width={5.5}
      />
    </svg>
  );
}
