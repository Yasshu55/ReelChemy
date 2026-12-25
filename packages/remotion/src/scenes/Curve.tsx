import type { SceneElement } from "@reelchemy/edl";
import { at, type ElementProps, LETTERS, type RowProps } from "./element.ts";
import { heightAt, linePath, type LineShape } from "./shapes.ts";
import { arrive, type Box } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

type Row = Extract<SceneElement, { kind: "curve" }>["rows"][number];
const ALONG: Record<Row["at"], number> = { start: 0, middle: 0.5, end: 1 };
const CLEAR = 24;

/** Where the line goes, and each label next to its point, clear of the line. */
export function planCurve(shape: LineShape, places: readonly Row["at"][], box: Box) {
  const share = places.length > 2 ? 0.31 : 0.45;
  const label = { width: box.width * share, height: Math.min(130, box.height * 0.23) };
  const sideOf = (place: Row["at"]) => {
    const along = ALONG[place];
    const height = heightAt(shape, along);
    if (height < 0.3) return "below" as const;
    const slope = heightAt(shape, along + 0.02) - heightAt(shape, along - 0.02);
    if (height > 0.6 || Math.abs(slope) < 0.005) return "above" as const;
    return slope > 0 ? ("left" as const) : ("right" as const);
  };
  const sides = places.map(sideOf);
  const plot = { x: box.x + 24, y: box.y + CLEAR + (sides.includes("above") ? label.height : 0), width: box.width - 48, height: 0 };
  plot.height = box.y + box.height - plot.y - CLEAR - (sides.includes("below") ? label.height : 0);
  const labels = places.map((place, index) => {
    const along = ALONG[place];
    const point = { x: plot.x + along * plot.width, y: plot.y + (1 - heightAt(shape, along)) * plot.height };
    const side = sides[index]!;
    const x = side === "left" ? point.x - CLEAR - label.width : side === "right" ? point.x + CLEAR : place === "start" ? box.x : place === "end" ? box.x + box.width - label.width : point.x - label.width / 2;
    const y = side === "below" ? plot.y + plot.height + CLEAR : point.y - CLEAR - label.height;
    const align = side === "left" || (place === "end" && side !== "right") ? ("right" as const) : place === "middle" && side !== "right" ? ("center" as const) : ("left" as const);
    return { along, point, box: { x, y, ...label }, align, isBelow: side === "below" };
  });
  return { plot, labels };
}

/** How something goes over time. The line reaches each point as it is named. */
export function Curve({ element, rows, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & RowProps & {
  element: Extract<SceneElement, { kind: "curve" }>;
}) {
  const { colors } = theme;
  const { plot, labels } = planCurve(element.shape, element.rows.map(({ at: place }) => place), box);
  const texts = rows.map((row) => writeLine(row).split(" "));
  const size = Math.min(...texts.map((words, index) => fitWords(words, { size: 54, width: labels[index]!.box.width, height: labels[index]!.box.height, lines: 3 }).size));
  // Along the line, whatever the order in which its points are named.
  const stops = labels.map(({ along }, index) => ({ along, from: partFrames[index]! })).sort((a, b) => a.from - b.from);
  let until = 0;
  for (const { along, from } of stops) until = Math.max(until, until + (along - until) * arrive(frame, from - 12, 14, endFrame));
  until += (1 - until) * arrive(frame, (stops.at(-1)?.from ?? 0) + 8, 20, endFrame);
  if (isReturning) until = 1;
  return (
    <>
      <svg aria-hidden width={plot.width} height={plot.height} style={{ position: "absolute", left: plot.x, top: plot.y, overflow: "visible" }}>
        <path d={`M-24 ${plot.height} H${plot.width + 24}`} stroke={colors.line} strokeWidth={5} strokeLinecap="round" />
        {until > 0 && (
          <>
            <path d={`${linePath(element.shape, plot.width, plot.height, until)} L ${until * plot.width} ${plot.height} L 0 ${plot.height} Z`} fill={accent} opacity={0.14} />
            <path d={linePath(element.shape, plot.width, plot.height, until)} fill="none" stroke={accent} strokeWidth={11} strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {labels.map(({ point }, index) => {
          const shown = isReturning ? 1 : arrive(frame, partFrames[index]!, 6, endFrame);
          return <circle key={index} cx={point.x - plot.x} cy={point.y - plot.y} r={17 * shown} fill={colors.sheet} stroke={colors.ink} strokeWidth={8 * shown} />;
        })}
      </svg>
      {labels.map(({ box: place, align, isBelow }, index) => {
        const { lines } = fitWords(texts[index]!, { size, width: place.width, height: Infinity, lines: 9 });
        return (
          <div key={index} dir="auto" style={{ ...at(place), ...LETTERS, display: "flex", flexDirection: "column", justifyContent: isBelow ? "flex-start" : "flex-end", textAlign: align, fontSize: size, lineHeight: LINE_HEIGHT, color: colors.ink, opacity: isReturning ? 1 : arrive(frame, partFrames[index]!, 7, endFrame) }}>
            {lines.map((indexes) => (
              <div key={indexes[0]}>{indexes.map((one) => texts[index]![one]).join(" ")}</div>
            ))}
          </div>
        );
      })}
    </>
  );
}
