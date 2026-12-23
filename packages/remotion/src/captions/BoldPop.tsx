import { interpolate } from "remotion";
import type { CaptionWordProps } from "./pages.ts";

/** Heavy outlined text. Each word jumps as it is spoken. */
export function BoldPop({
  word,
  active,
  age,
  textColor,
  highlightColor,
}: CaptionWordProps) {
  const scale = active
    ? interpolate(age, [0, 3, 6], [0.85, 1.12, 1], { extrapolateRight: "clamp" })
    : 1;
  const highlighted = active || word.emphasis !== "none";
  return (
    <span
      style={{
        display: "inline-block",
        fontWeight: 900,
        // Room for the outline, which would otherwise fill the space.
        margin: "0 0.09em",
        color: highlighted ? highlightColor : textColor,
        // The outline is drawn first, so it never eats into the letters.
        WebkitTextStroke: "0.16em #000000",
        paintOrder: "stroke fill",
        textShadow: "0 0.06em 0.12em rgba(0, 0, 0, 0.6)",
        transform: `scale(${scale})`,
      }}
    >
      {word.text}
    </span>
  );
}
