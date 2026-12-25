import type { SceneElement } from "@reelchemy/edl";
import { Stroke } from "./Drawn.tsx";
import { at, type ElementProps, LETTERS, type RowProps, tile, WAITING } from "./element.ts";
import { linePath } from "./shapes.ts";
import { arrive, type Box } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

const GAP = 28;
const INSET = 34;

/** Where the two sides are: next to each other if there is width, otherwise one above the other. */
export function placeSides(box: Box): [Box, Box] {
  if (box.width > box.height * 1.05) {
    const width = (box.width - GAP) / 2;
    return [{ ...box, width }, { ...box, x: box.x + width + GAP, width }];
  }
  const height = (box.height - GAP) / 2;
  return [{ ...box, height }, { ...box, y: box.y + height + GAP, height }];
}

/** Two things that the speaker sets against each other. */
export function Contrast({ element, rows, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & RowProps & {
  element: Extract<SceneElement, { kind: "contrast" }>;
}) {
  const { colors, graphics } = theme;
  const sides = placeSides(box);
  const hasLines = element.rows.some(({ line }) => line !== null);
  const texts = rows.map((row) => writeLine(row).split(" "));
  const inner = { width: sides[0].width - 2 * INSET, height: sides[0].height - 2 * INSET };
  const textHeight = hasLines ? inner.height * 0.46 : inner.height;
  // Both sides are written in one size, so that neither looks more important by accident.
  const size = Math.min(...texts.map((words) => fitWords(words, { size: 92, width: inner.width, height: textHeight, lines: 4 }).size));
  return element.rows.map(({ line, rejected }, index) => {
    const side = sides[index]!;
    const from = partFrames[index]!;
    const shown = isReturning ? 1 : arrive(frame, from, 8, endFrame);
    const words = texts[index]!;
    const { lines } = fitWords(words, { size, width: inner.width, height: Infinity, lines: 9 });
    const color = rejected ? colors.muted : index === 1 ? accent : colors.bar;
    const drawn = isReturning ? 1 : arrive(frame, from + 5, 18, endFrame);
    const plot = inner.height - textHeight - 26;
    const crossed = rejected ? (isReturning ? 1 : arrive(frame, from + 10, 9, endFrame)) : 0;
    return (
      <div key={index} style={{ ...at(side), ...tile(theme, shown > 0 && !rejected && element.rows[1 - index]!.rejected ? accent : undefined), opacity: WAITING + (1 - WAITING) * shown }}>
        <div style={{ position: "absolute", left: INSET - 4, top: INSET - 4, ...inner, opacity: shown, transform: `translateY(${(1 - shown) * 24 * theme.motion.rise}px)` }}>
          <div dir="auto" style={{ ...LETTERS, position: "relative", height: textHeight, display: "flex", flexDirection: "column", justifyContent: "center", textAlign: "center", fontSize: size, lineHeight: LINE_HEIGHT, color: rejected ? colors.muted : colors.ink }}>
            {lines.map((indexes) => (
              <div key={indexes[0]}>
                <span style={{ position: "relative" }}>
                  {indexes.map((one) => words[one]).join(" ")}
                  {crossed > 0 && (
                    <span style={{ position: "absolute", left: "-0.06em", top: "0.62em", height: "0.09em", width: `calc(${crossed * 100}% + ${crossed * 0.12}em)`, borderRadius: "0.05em", backgroundColor: accent, transform: graphics.marks === "drawn" ? "rotate(-1.2deg)" : "none" }} />
                  )}
                </span>
              </div>
            ))}
          </div>
          {line !== null && plot > 40 && (
            <svg aria-hidden width={inner.width} height={plot} style={{ position: "absolute", left: 0, bottom: 0, overflow: "visible" }}>
              <path d={`M0 ${plot} H${inner.width}`} stroke={colors.line} strokeWidth={4} />
              <Stroke path={linePath(line, inner.width, plot - 10)} drawn={drawn} color={color} width={11} />
            </svg>
          )}
        </div>
      </div>
    );
  });
}
