import type { CaptionWordProps } from "./pages.ts";

/** Black or white, whichever is easier to read on a #RRGGBB color. */
export function readableOn(color: string): string {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  // Above this WCAG luminance, black has the higher contrast.
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#FFFFFF";
}

/** A colored box moves from word to word. */
export function HighlightBox({
  word,
  active,
  textColor,
  highlightColor,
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
        textShadow: active ? "none" : "0 0.04em 0.16em rgba(0, 0, 0, 0.9)",
      }}
    >
      {word.text}
    </span>
  );
}
