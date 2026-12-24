/** The one visual system of Auto Edit: warm grid paper, ink, a single accent. */
export const PAPER = "#FBF3E4";
export const GRID = "#F0E4CD";
export const SHEET = "#FFFDF8";
export const INK = "#1A1714";
export const MUTED = "#6F6557";
export const ACCENT = "#D9480F";

/** WCAG luminance of a #RRGGBB color, from 0 to 1. */
export function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) => {
    const channel = parseInt(color.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast of two colors, from 1 to 21. */
export function contrast(a: string, b: string): number {
  const [light = 0, dark = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/** What lies behind a text. */
export type Surface = "footage" | "paper";

/** The colors the user chose, replaced on paper where they would not show. */
export function textColors(style: { textColor: string; highlightColor: string }, surface: Surface) {
  if (surface === "footage") return { text: style.textColor, focus: style.highlightColor };
  const text = contrast(style.textColor, PAPER) >= 4.5 ? style.textColor : INK;
  // Large, heavy text needs 3 : 1.
  const focus = contrast(style.highlightColor, PAPER) >= 3 ? style.highlightColor : ACCENT;
  return { text, focus };
}
