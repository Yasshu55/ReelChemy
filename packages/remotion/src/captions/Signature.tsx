import type { CaptionWordProps } from "./pages.ts";

/**
 * A plain stand-in until ticket AE.3 draws the look of SPEC.md §7.6. Words
 * brighten once spoken. The focus and handwritten words use the color, which
 * is also how the final look treats a script without a handwriting font.
 */
export function Signature({ word, age, textColor, highlightColor }: CaptionWordProps) {
  const isMarked = word.emphasis !== "none" || word.lettering === "script";
  return (
    <span
      style={{
        display: "inline-block",
        fontWeight: 800,
        color: isMarked ? highlightColor : textColor,
        opacity: age >= 0 ? 1 : 0.6,
        textShadow: "0 0.03em 0.14em rgba(0, 0, 0, 0.85)",
      }}
    >
      {word.text}
    </span>
  );
}
