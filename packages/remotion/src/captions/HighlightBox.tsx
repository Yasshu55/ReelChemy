import { luminance } from "../theme.ts";
import type { CaptionWordProps } from "./pages.ts";

/** Black or white, whichever is easier to read on a #RRGGBB color. */
export function readableOn(color: string): string {
  // Above this WCAG luminance, black has the higher contrast.
  return luminance(color) > 0.179 ? "#000000" : "#FFFFFF";
}

/** A colored box moves from word to word. */
export function HighlightBox({
  word,
  active,
  textColor,
  highlightColor,
  surface,
}: CaptionWordProps) {
  const emphasized = word.emphasis !== "none";
  return (
    <span
      style={{
        display: "inline-block",
        fontWeight: 800,
        padding: "0 0.2em",
        borderRadius: "0.18em",
        backgroundColor: active ? highlightColor : "transparent",
        color: active
          ? readableOn(highlightColor)
          : emphasized
            ? highlightColor
            : textColor,
        textShadow: active || surface === "paper" ? "none" : "0 0.04em 0.16em rgba(0, 0, 0, 0.9)",
      }}
    >
      {word.text}
    </span>
  );
}
