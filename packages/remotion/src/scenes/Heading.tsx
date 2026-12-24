import { backing } from "../captions/Signature.tsx";
import { DESIGN_FONT } from "../fonts.ts";
import { textWidth } from "../measure.ts";
import { INK, type Surface } from "../theme.ts";
import { arrive, type Box } from "./stage.ts";

/** With the space below it. */
export const HEADING_HEIGHT = 78;
const SIZE = 40;
const SPACING = 0.06;

/** What a graphic is about, in small capitals. */
export function Heading({
  text,
  surface,
  box,
  frame,
  startFrame,
  endFrame,
}: {
  text: string;
  surface: Surface;
  box: Box;
  frame: number;
  startFrame: number;
  endFrame: number;
}) {
  const upper = text.toUpperCase();
  // textWidth counts the tighter spacing of running text.
  const width = textWidth(upper, "sans") + upper.length * (SPACING + 0.03);
  const color = surface === "paper" ? INK : "#FFFFFF";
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
