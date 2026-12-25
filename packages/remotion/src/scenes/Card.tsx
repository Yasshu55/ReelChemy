import type { SceneElement } from "@reelchemy/edl";
import { DESIGN_FONT } from "../fonts.ts";
import { SANS_SPACING, textWidth } from "../measure.ts";
import type { ElementProps } from "./element.ts";
import { arrive } from "./stage.ts";
import { fitLine, writeLine } from "./words.ts";

/** A name or a call to action on the picture of the speaker. */
export function Card({ element, words, detail, box, frame, startFrame, endFrame, accent, theme }: ElementProps & {
  element: Extract<SceneElement, { kind: "card" }>;
  words: readonly { text: string }[];
  detail: readonly { text: string }[];
}) {
  const { colors, graphics, motion } = theme;
  const isPlain = graphics.card === "plain";
  const isAction = element.role === "action";
  const shown = arrive(frame, startFrame, 9, endFrame);
  const [line, more] = [writeLine(words), writeLine(detail)];
  const inset = 44;
  const room = box.width - 2 * inset;
  const size = fitLine(line, 68, room);
  const moreSize = fitLine(more, 40, room);
  const width = Math.max(textWidth(line, "sans") * size, textWidth(more, "sans") * moreSize) * 1.03 + 2 * inset;
  return (
    <div
      dir="auto"
      style={{
        position: "absolute",
        left: isAction || isPlain ? box.x + (box.width - width) / 2 : box.x,
        top: box.y,
        width,
        boxSizing: "border-box",
        padding: `20px ${inset}px 24px`,
        borderRadius: isAction ? 60 : 22,
        borderLeft: isAction || isPlain ? "none" : `14px solid ${accent}`,
        backgroundColor: isAction ? accent : colors.sheet,
        color: isAction ? "#FFFFFF" : colors.ink,
        boxShadow: "0 14px 40px rgba(20, 16, 10, 0.32)",
        fontFamily: DESIGN_FONT,
        fontWeight: 800,
        letterSpacing: `${SANS_SPACING}em`,
        textAlign: isAction || isPlain ? "center" : "left",
        whiteSpace: "nowrap",
        opacity: shown,
        transform: `translateY(${(1 - shown) * 50 * motion.rise}px)`,
      }}
    >
      <div style={{ fontSize: size, lineHeight: 1.2 }}>{line}</div>
      {more !== "" && <div style={{ fontSize: moreSize, lineHeight: 1.3, color: isAction ? "#FFFFFF" : colors.muted }}>{more}</div>}
    </div>
  );
}
