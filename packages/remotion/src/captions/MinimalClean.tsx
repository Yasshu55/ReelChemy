import type { CaptionWordProps } from "./pages.ts";

/** Quiet text. Words brighten once spoken. Only emphasis uses the color. */
export function MinimalClean({
  word,
  age,
  textColor,
  highlightColor,
  surface,
}: CaptionWordProps) {
  return (
    <span
      style={{
        display: "inline-block",
        fontWeight: 600,
        color: word.emphasis === "none" ? textColor : highlightColor,
        opacity: age >= 0 ? 1 : 0.6,
        textShadow: surface === "paper" ? "none" : "0 0.03em 0.14em rgba(0, 0, 0, 0.85)",
      }}
    >
      {word.text}
    </span>
  );
}
