import { backing } from "../captions/Signature.tsx";
import { DESIGN_FONT } from "../fonts.ts";
import { textWidth } from "../measure.ts";
import type { Surface, Theme } from "../theme.ts";
import { arrive, type Box } from "./stage.ts";

/** With the space below it. */
export const HEADING_HEIGHT = 78;
const SIZE = 40;
const PILL_SIZE = 32;
const PILL_INSET = 22;
const SPACING = 0.06;

/** What a graphic is about, in small capitals or on a dark label. */
export function Heading({
  text,
  surface,
  box,
  frame,
  startFrame,
  endFrame,
  theme,
}: {
  text: string;
  surface: Surface;
  box: Box;
  frame: number;
  startFrame: number;
  endFrame: number;
  theme: Theme;
}) {
  const isPill = theme.graphics.heading === "pill";
  if (isPill) {
    const size = Math.min(PILL_SIZE, (box.width - 2 * PILL_INSET) / textWidth(text, "sans"));
    return (
      <div
        dir="auto"
        style={{
          position: "absolute",
          left: box.x,
          top: box.y,
          padding: `9px ${PILL_INSET}px 11px`,
          borderRadius: 40,
          whiteSpace: "nowrap",
          fontFamily: DESIGN_FONT,
          fontWeight: 800,
          fontSize: size,
          lineHeight: 1.2,
          letterSpacing: "-0.01em",
          color: theme.colors.sheet,
          backgroundColor: theme.colors.ink,
          opacity: arrive(frame, startFrame, 8, endFrame),
        }}
      >
        {text}
      </div>
    );
  }
  const upper = text.toUpperCase();
  // textWidth counts the tighter spacing of running text.
  const width = textWidth(upper, "sans") + upper.length * (SPACING + 0.03);
  const color = surface === "paper" ? theme.colors.ink : "#FFFFFF";
  return (
    <div
      dir="auto"
      style={{
        position: "absolute",
        left: box.x,
        width: box.width,
        top: box.y,
        whiteSpace: "nowrap",
        fontFamily: DESIGN_FONT,
        fontWeight: 800,
        fontSize: Math.min(SIZE, box.width / width),
        lineHeight: 1.3,
        letterSpacing: `${SPACING}em`,
        color,
        textShadow: backing(color, surface),
        opacity: arrive(frame, startFrame, 8, endFrame),
      }}
    >
      {upper}
    </div>
  );
}
