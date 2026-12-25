import { DESIGN_FONT, SCRIPT_FONT } from "../fonts.ts";
import { faceOf, SANS_SPACING } from "../measure.ts";
import { Underline } from "../scenes/Drawn.tsx";
import { arrive } from "../scenes/stage.ts";
import { contrast, luminance, paint, type Surface } from "../theme.ts";
import { faceSize, isFocus, leadingOf, type TypeWord } from "../typeset.ts";
import type { CaptionWordProps } from "./pages.ts";

/** A soft edge that keeps text readable on any footage. None on paper. */
export function backing(color: string, surface: Surface): string {
  if (surface === "paper") return "none";
  const shade = luminance(color) > 0.18 ? "0, 0, 0" : "255, 255, 255";
  return [
    `0 0.02em 0.05em rgba(${shade}, 0.45)`,
    `0 0.04em 0.22em rgba(${shade}, 0.5)`,
    `0 0.06em 0.7em rgba(${shade}, 0.45)`,
  ].join(", ");
}

/** The lettering of one word, without its color. */
export function lettering(word: TypeWord) {
  const isScript = faceOf(word) === "script";
  return {
    display: "inline-block",
    fontFamily: isScript ? SCRIPT_FONT : DESIGN_FONT,
    fontWeight: isScript ? 700 : 800,
    fontSize: `${faceSize(word)}em`,
    lineHeight: leadingOf(word),
    letterSpacing: isScript ? 0 : `${SANS_SPACING}em`,
    fontVariantNumeric: "tabular-nums",
    // Capitals would tear handwriting apart.
    ...(isScript ? { textTransform: "none" as const } : {}),
  };
}

/** Speech in heavy type, its focus in color, and handwriting where chosen. */
export function Signature({
  word,
  age,
  textColor,
  highlightColor,
  surface = "footage",
  underline = null,
  blockRadius,
  theme,
}: CaptionWordProps) {
  const isScript = faceOf(word) === "script";
  // On paper a focus is a block of color. On footage that would hide too much, unless the style is made of it.
  const { as, uppercase } = theme?.captions.focus ?? { as: "usual", uppercase: false };
  const hasBlock = as === "block" || (as === "usual" && surface === "paper");
  const isBlock = hasBlock && isFocus(word) && !isScript && age >= 0;
  const onBlock = contrast("#FFFFFF", highlightColor) >= 2.5 ? "#FFFFFF" : "#111111";
  const color = isBlock ? onBlock : isFocus(word) || isScript ? highlightColor : textColor;
  // Scales from the middle of its own box, so no other word moves.
  const grown = isFocus(word) && age >= 0 ? 0.94 + 0.06 * arrive(age, 0, 5) : 1;
  return (
    <span
      style={{
        ...lettering(word),
        position: "relative",
        color,
        opacity: age >= 0 ? 1 : surface === "paper" ? 0.35 : 0.55,
        textShadow: isBlock ? "none" : backing(color, surface),
        ...(uppercase && isFocus(word) && !isScript ? { textTransform: "uppercase" as const } : {}),
        ...(theme && !isBlock && color === highlightColor ? paint(color, theme, surface === "footage") : {}),
        ...(isBlock
          ? {
              // The shadows reach the next word of the same focus.
              backgroundColor: highlightColor,
              boxShadow: `0.12em 0 0 ${highlightColor}, -0.12em 0 0 ${highlightColor}`,
              ...(blockRadius ? { borderRadius: blockRadius } : {}),
            }
          : {}),
        ...(grown === 1 ? {} : { transform: `scale(${grown})` }),
      }}
    >
      {word.text}
      {underline !== null && <Underline width={underline} drawn={arrive(age, 0, 8)} color={color} />}
    </span>
  );
}
