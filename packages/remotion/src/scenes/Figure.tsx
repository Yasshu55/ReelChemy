import type { Fact, SceneElement } from "@reelchemy/edl";
import { paint } from "../theme.ts";
import { DESIGN_FONT } from "../fonts.ts";
import { SANS_SPACING, textWidth } from "../measure.ts";
import { Stroke } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import { countTo, writeFigure, writeNumber } from "./figures.ts";
import { arrive } from "./stage.ts";
import { fitLine, writeLine } from "./words.ts";

const COUNT_FRAMES = 24;
const SIDE = 10;

/** One figure of the speaker, counting up, with a share as squares beside it. */
export function Figure({ element, fact, label, box, frame, startFrame, endFrame, isReturning, accent, theme }: ElementProps & {
  element: Extract<SceneElement, { kind: "figure" }>;
  fact: Fact | undefined;
  /** The words below it, with the frame at which each is said. */
  label: readonly { text: string; startFrame: number }[];
}) {
  if (!fact) return null;
  const { colors, graphics } = theme;
  const write = (value: number) => (fact.unit === null ? writeNumber(value) : writeFigure(value, fact.unit));
  const share = isReturning ? 1 : arrive(frame, startFrame, COUNT_FRAMES, endFrame);
  const final = write(fact.value);
  const width = element.grid ? box.width * 0.5 : box.width;
  const size = fitLine(final, Math.min(box.height * (label.length > 0 ? 0.5 : 0.66), 330), width);
  const line = writeLine(label);
  const labelSize = fitLine(line, 62, width);
  const drawn = arrive(frame, startFrame + COUNT_FRAMES - 6, 10, endFrame);
  const length = textWidth(final, "sans") * size;
  const squares = Math.round(fact.value);
  const grid = Math.min(box.width * 0.43, box.height * 0.86);
  const step = grid / SIDE;
  return (
    <div style={{ position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height, fontFamily: DESIGN_FONT, fontWeight: 800, letterSpacing: `${SANS_SPACING}em` }}>
      <div
        style={{
          position: "absolute",
          left: 0,
          width,
          top: "50%",
          transform: "translateY(-50%)",
          textAlign: element.grid ? "left" : "center",
          whiteSpace: "nowrap",
          opacity: Math.min(1, share * 3),
        }}
      >
        <div style={{ position: "relative", display: "inline-block", fontSize: size, lineHeight: 1.12, ...(graphics.figure === "ink" ? { color: colors.ink } : paint(accent, theme)), fontVariantNumeric: "tabular-nums" }}>
          {write(countTo(fact.value, share))}
          {graphics.marks === "drawn" && <svg aria-hidden width={length} height={size * 0.2} viewBox={`0 0 ${length} ${size * 0.2}`} style={{ position: "absolute", left: 0, bottom: -size * 0.09, overflow: "visible" }}>
            <Stroke path={`M0 ${size * 0.12} C ${length * 0.3} ${size * 0.02}, ${length * 0.7} 0, ${length} ${size * 0.07}`} drawn={drawn} color={colors.ink} width={size * 0.035} />
          </svg>}
        </div>
        {label.length > 0 && (
          <div
            style={{
              marginTop: size * 0.12,
              fontSize: labelSize,
              lineHeight: 1.25,
              color: colors.ink,
              opacity: arrive(frame, Math.max(startFrame, label[0]!.startFrame), 8, endFrame),
            }}
          >
            {line}
          </div>
        )}
      </div>
      {element.grid && (
        <svg aria-hidden width={grid} height={grid} style={{ position: "absolute", right: 0, top: (box.height - grid) / 2 }}>
          {Array.from({ length: SIDE * SIDE }, (_, index) => (
            <rect
              key={index}
              x={(index % SIDE) * step + step * 0.1}
              y={Math.floor(index / SIDE) * step + step * 0.1}
              width={step * 0.8}
              height={step * 0.8}
              rx={step * (graphics.share === "dots" ? 0.4 : 0.16)}
              fill={index < Math.round(squares * share) ? accent : colors.line}
            />
          ))}
        </svg>
      )}
    </div>
  );
}
