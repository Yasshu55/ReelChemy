import type { SceneElement } from "@reelchemy/edl";
import { DESIGN_FONT } from "../fonts.ts";
import { SANS_SPACING, textWidth } from "../measure.ts";
import { Stroke } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import { arrive } from "./stage.ts";
import { fitLine, writeLine } from "./words.ts";

/** The highest row and the space between rows, as cards or as lines of a table. */
const SIZES = { cards: { most: 168, gap: 18 }, lines: { most: 116, gap: 0 } } as const;

/** Rows that wait empty and fill one by one, as the speaker names them. */
export function List({ element, rows, partFrames, box, frame, startFrame, endFrame, isReturning, accent, theme }: ElementProps & {
  element: Extract<SceneElement, { kind: "list" }>;
  rows: readonly (readonly { text: string }[])[];
  /** When each row fills. */
  partFrames: readonly number[];
}) {
  const { ink: INK, line: LINE, muted: MUTED, sheet: SHEET } = theme.colors;
  const isTable = theme.graphics.rows === "lines";
  const { most, gap: GAP } = SIZES[theme.graphics.rows];
  const height = Math.min(most, (box.height - GAP * (rows.length - 1)) / rows.length);
  const lines = rows.map(writeLine);
  const mark = height * (isTable ? 0.4 : 0.52);
  const inset = height * 0.24;
  const room = box.width - mark - inset * 3;
  const size = Math.min(...lines.map((line) => fitLine(line, height * 0.42, room)));
  const top = (box.height - rows.length * height - (rows.length - 1) * GAP) / 2;
  const newest = partFrames.reduce((best, from, index) => (from <= frame && from >= (partFrames[best] ?? -1) ? index : best), -1);
  return (
    <div style={{ position: "absolute", left: box.x, top: box.y + top, width: box.width, fontFamily: DESIGN_FONT, fontWeight: 800, letterSpacing: `${SANS_SPACING}em` }}>
      {lines.map((line, index) => {
        const from = partFrames[index] ?? startFrame;
        const shown = isReturning ? 1 : arrive(frame, from, 8, endFrame);
        const struck = element.rows[index]?.struck ?? false;
        const crossed = struck ? (isReturning ? 1 : arrive(frame, from + 10, 9, endFrame)) : 0;
        const isNewest = index === newest;
        const length = textWidth(line, "sans") * size;
        return (
          <div
            key={index}
            style={{
              position: "relative",
              height,
              marginBottom: GAP,
              boxSizing: "border-box",
              ...(isTable
                ? {
                    borderBottom: `2px solid ${index === lines.length - 1 ? "transparent" : LINE}`,
                    // The row that is being said, in a light tint.
                    backgroundColor: isNewest && !struck ? `${accent}26` : "transparent",
                    borderRadius: isNewest && !struck ? height * 0.14 : 0,
                  }
                : {
                    borderRadius: height * 0.2,
                    border: `3px solid ${isNewest && !struck ? accent : LINE}`,
                    backgroundColor: SHEET,
                    opacity: 0.45 + 0.55 * shown,
                  }),
            }}
          >
            {shown > 0 && (
              <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", gap: inset, paddingLeft: inset, opacity: shown, transform: `translateX(${(1 - shown) * -30}px)` }}>
                <div
                  style={{
                    flex: "none",
                    width: mark,
                    height: mark,
                    borderRadius: element.style === "numbers" ? mark * 0.28 : mark,
                    ...(isTable && element.style === "numbers" ? { color: MUTED } : { backgroundColor: struck ? MUTED : accent, color: "#FFFFFF" }),
                    fontSize: mark * 0.58,
                    lineHeight: `${mark}px`,
                    textAlign: "center",
                    letterSpacing: 0,
                  }}
                >
                  {element.style === "numbers" ? (
                    index + 1
                  ) : (
                    <svg aria-hidden viewBox="0 0 100 100" width={mark} height={mark} style={{ display: "block" }}>
                      <Stroke path={struck ? "M33 33 L67 67 M67 33 L33 67" : "M28 52 L44 67 L73 35"} drawn={shown} color="#FFFFFF" width={11} />
                    </svg>
                  )}
                </div>
                <div dir="auto" style={{ position: "relative", fontSize: size, lineHeight: 1.2, whiteSpace: "nowrap", color: struck ? MUTED : INK }}>
                  {line}
                  <svg aria-hidden width={length} height={size} style={{ position: "absolute", left: 0, top: size * 0.12, overflow: "visible" }}>
                    <Stroke path={theme.graphics.marks === "clean" ? `M0 ${size * 0.52} H ${length}` : `M${-size * 0.1} ${size * 0.56} C ${length * 0.3} ${size * 0.42}, ${length * 0.7} ${size * 0.62}, ${length + size * 0.1} ${size * 0.46}`} drawn={crossed} color={accent} width={size * 0.11} />
                  </svg>
                </div>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
