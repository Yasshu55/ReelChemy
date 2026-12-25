import { type Fact, readComparison, type SceneElement } from "@reelchemy/edl";
import { DESIGN_FONT } from "../fonts.ts";
import { SANS_SPACING, textWidth } from "../measure.ts";
import { Stroke } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import { countTo, writeFigure } from "./figures.ts";
import { arrive } from "./stage.ts";

type Element = Extract<SceneElement, { kind: "comparison" }>;

const GROW_FRAMES = 16;
/** Heights in units that shrink with the space: label, bar, gap, result. */
const LABEL = 1.25;
const BAR = 0.78;
const GAP = 0.5;
const RESULT = 3;
const ROW = LABEL + BAR + GAP;
const MAX_UNIT = 118;

/** The height the element asks for, to share a scene with others. */
export const comparisonUnits = ({ factIds, result }: Element) => factIds.length * ROW + (result ? RESULT : 0);

const RESULT_NAMES = { difference: "difference", sum: "in total", ratio: "the ratio" } as const;

/**
 * Bars on one scale that starts at zero, each with its figure beside it, then
 * what follows from them. Every number comes from the speaker's words or is
 * computed from those.
 */
export function Comparison({
  element,
  facts,
  partFrames,
  isNamed,
  box,
  frame,
  endFrame,
  isReturning,
  accent,
  theme,
}: ElementProps & {
  element: Element;
  facts: readonly Fact[];
  /** When each bar, and then the result, appears. */
  partFrames: readonly number[];
  /** Other words in the scene already say what the result is. */
  isNamed: boolean;
}) {
  const reading = readComparison(element, facts);
  if (!reading.ok) return null;
  const { bars, unit, result } = reading;
  const { ink: INK, muted: MUTED } = theme.colors;
  const units = comparisonUnits(element);
  const size = Math.min(box.height / units, MAX_UNIT);
  const top = (box.height - units * size) / 2;
  const most = Math.max(...bars.map(({ value }) => value));
  const shareOf = (part: number) => (isReturning ? 1 : arrive(frame, partFrames[part] ?? 0, GROW_FRAMES, endFrame));
  /** The largest size at which a figure fits. */
  const fit = (text: string, wanted: number, width: number) => Math.min(wanted, width / textWidth(text, "sans"));

  const labels = bars.map(({ value }) => writeFigure(value, unit));
  const labelSize = Math.min(...labels.map((label) => fit(label, size * 1.12, box.width * 0.7)));
  const last = bars.length - 1;
  const lastWidth = most > 0 ? (bars[last]!.value / most) * box.width : 0;
  const resultTop = bars.length * ROW * size;
  const resultUnit = element.result?.operation === "ratio" ? "time" : unit;
  const resultText = result === null ? "" : writeFigure(result, resultUnit);
  const resultSize = fit(resultText || "0", size * 2.05, box.width * 0.86);
  const resultShare = shareOf(bars.length);

  // From the end of the last bar to the result, clear of both.
  const start = { x: Math.min(lastWidth + size * 0.4, box.width * 0.72), y: (last * ROW + LABEL + BAR * 0.7) * size };
  if (lastWidth > box.width * 0.62) start.y = (last * ROW + LABEL + BAR + 0.12) * size;
  const end = {
    x: Math.min(textWidth(resultText, "sans") * resultSize * 0.72, start.x + size * 1.1),
    y: resultTop + size * 0.72,
  };
  const bend = Math.max(start.x, end.x) + size * 0.9;

  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        top: box.y + top,
        width: box.width,
        height: units * size,
        fontFamily: DESIGN_FONT,
        fontWeight: 800,
        letterSpacing: `${SANS_SPACING}em`,
        fontVariantNumeric: "tabular-nums",
        whiteSpace: "nowrap",
      }}
    >
      {bars.map((bar, index) => {
        const share = shareOf(index);
        if (share === 0) return null;
        const color = index === last ? accent : theme.colors.bar;
        return (
          <div key={bar.id} style={{ position: "absolute", top: index * ROW * size, left: 0, right: 0 }}>
            <div style={{ height: LABEL * size, fontSize: labelSize, lineHeight: `${LABEL * size}px`, color }}>
              {writeFigure(countTo(bar.value, share), unit)}
              {bar.per !== null && (
                <span
                  style={{
                    marginLeft: "0.6em",
                    fontSize: "0.36em",
                    letterSpacing: 0,
                    color: MUTED,
                    opacity: arrive(frame, partFrames[index] ?? 0, 8, endFrame),
                  }}
                >
                  per {bar.per}
                </span>
              )}
            </div>
            <div
              style={{
                width: most > 0 ? (bar.value / most) * box.width * share : 0,
                height: BAR * size,
                borderRadius: size * 0.1,
                backgroundColor: color,
              }}
            />
          </div>
        );
      })}
      {result !== null && resultShare > 0 && (
        <>
          {theme.graphics.marks === "drawn" ? <svg aria-hidden width={box.width} height={units * size} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
            <Stroke
              path={`M${start.x} ${start.y} C ${bend} ${start.y}, ${bend} ${(start.y + end.y) / 2}, ${end.x} ${end.y}`}
              drawn={Math.min(1, resultShare * 1.25)}
              color={accent}
              width={size * 0.085}
            />
            <Stroke
              path={`M${end.x + size * 0.08} ${end.y - size * 0.4} L ${end.x} ${end.y} L ${end.x + size * 0.45} ${end.y - size * 0.05}`}
              drawn={Math.max(0, (resultShare - 0.75) * 4)}
              color={accent}
              width={size * 0.085}
            />
          </svg> : (
            <div style={{ position: "absolute", left: 0, top: resultTop + size * 0.25, width: box.width * Math.min(1, resultShare * 1.25), height: 3, backgroundColor: theme.colors.line }} />
          )}
          <div
            style={{
              position: "absolute",
              top: resultTop + size * 0.82,
              left: 0,
              fontSize: resultSize,
              lineHeight: `${size * 2.1}px`,
              color: INK,
              opacity: Math.min(1, resultShare * 1.6),
              transform: `translateY(${(1 - resultShare) * size * 0.3}px)`,
            }}
          >
            {resultText}
            {!isNamed && element.result && (
              <span style={{ marginLeft: "0.4em", fontSize: "0.24em", letterSpacing: 0, color: MUTED }}>
                {RESULT_NAMES[element.result.operation]}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}
