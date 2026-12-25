import { ORIGINAL_STYLE, type Style } from "@reelchemy/edl";

/** What a style decides about a picture (SPEC.md §4). Without one it is the original look. */
export type Theme = Style;
export const ORIGINAL: Theme = ORIGINAL_STYLE;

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
export function textColors(style: { textColor: string; highlightColor: string }, surface: Surface, { colors, graphics }: Theme = ORIGINAL) {
  if (surface === "footage") return { text: style.textColor, focus: style.highlightColor };
  // With a panel, a text lies on the card or beside it.
  const grounds = graphics.panel ? [colors.paper, colors.sheet] : [colors.paper];
  const reads = (color: string, least: number) => grounds.every((ground) => contrast(color, ground) >= least);
  const text = reads(style.textColor, 4.5) ? style.textColor : colors.ink;
  // Large, heavy text needs 3 : 1.
  const focus = reads(style.highlightColor, 3) ? style.highlightColor : colors.accent;
  return { text, focus };
}
