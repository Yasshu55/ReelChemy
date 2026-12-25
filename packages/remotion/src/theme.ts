import { ORIGINAL_STYLE, type Style, STYLE_LAYOUTS } from "@reelchemy/edl";

/** What a style decides about a picture (SPEC.md §4). Without one it is the original look. */
export type Theme = Style;
export const ORIGINAL: Theme = ORIGINAL_STYLE;

const channels = (color: string) => [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

/** WCAG luminance of a #RRGGBB color, from 0 to 1. */
export function luminance(color: string): number {
  const [r = 0, g = 0, b = 0] = channels(color).map((value) => {
    const channel = value / 255;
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

/** A page made of the speaker's own shot: how dark it gets, and how much of the paper lies over it. */
export const FOOTAGE_PAGE = { brightness: 0.4, veil: 0.6 };

/** The colors that a caption or a graphic can lie on, by name. The lightest and the darkest are enough. */
export function groundsOf({ colors, background }: Theme): Record<string, string> {
  const { paper, grid, sheet } = colors;
  const grounds: Record<string, string> = { paper, sheet };
  if (background.pattern === "glow") grounds.glow = grid;
  if (background.pattern === "footage") {
    // The brightest that a white shot can become.
    const { brightness, veil } = FOOTAGE_PAGE;
    grounds.footage = `#${channels(paper).map((value) => Math.round(255 * brightness * (1 - veil) + value * veil).toString(16).padStart(2, "0")).join("")}`;
  }
  return grounds;
}

type Layout = (typeof STYLE_LAYOUTS)[number];
/** Whether a layout has the card behind its graphics. */
export const hasPanel = ({ graphics: { panel } }: Theme, layout: Layout) => (panel?.layouts as readonly Layout[] | undefined)?.includes(layout) ?? false;

const withPanel = (theme: Theme, panel: Theme["graphics"]["panel"]): Theme => ({ ...theme, graphics: { ...theme.graphics, panel } });
/** Whether a sheet has other colors than the page. */
const isTwoToned = ({ graphics }: Theme) => Object.values(graphics.onSheet).some((color) => color !== undefined);

/** The theme of what lies on a sheet, which is plain whatever the page is. */
function onSheet(theme: Theme): Theme {
  if (!isTwoToned(theme)) return theme;
  const own = Object.fromEntries(Object.entries(theme.graphics.onSheet).filter(([, color]) => color !== undefined));
  return {
    ...theme,
    colors: { ...theme.colors, ...own },
    background: { ...theme.background, pattern: "plain" },
    graphics: { ...theme.graphics, onSheet: {} },
  };
}
/** The theme of the graphics in a layout: on its card, or else on the page. */
export const themeIn = (theme: Theme, layout: Layout): Theme => (hasPanel(theme, layout) ? onSheet(theme) : theme.graphics.panel ? withPanel(theme, null) : theme);
/** The theme of graphics that are made of small cards of their own. */
export const themeOfTiles = (theme: Theme): Theme => onSheet(theme);

/** The colors the user chose, replaced on paper where they would not show. */
export function textColors(style: { textColor: string; highlightColor: string }, surface: Surface, theme: Theme = ORIGINAL) {
  if (surface === "footage") return { text: style.textColor, focus: style.highlightColor };
  const { colors } = theme;
  // With a panel, a text lies on the card or beside it. Beside one with colors of its own there are only captions.
  const { sheet, ...page } = groundsOf(theme);
  const grounds = theme.graphics.panel && !isTwoToned(theme) ? { ...page, sheet } : page;
  const reads = (color: string, least: number) => Object.values(grounds).every((ground) => ground === undefined || contrast(color, ground) >= least);
  const text = reads(style.textColor, 4.5) ? style.textColor : colors.ink;
  // Large, heavy text needs 3 : 1.
  const focus = reads(style.highlightColor, 3) ? style.highlightColor : colors.accent;
  return { text, focus };
}

/**
 * The color of large words. The accent of the style can be a run of two
 * colors, and then a shadow has to follow the letters in another way. A color
 * that the user chose stays plain.
 */
export function paint(color: string, { colors, captions }: Theme, shadow = false) {
  const isOwn = [colors.accent, captions.highlightColor].some((own) => own.toLowerCase() === color.toLowerCase());
  if (!colors.shine || !isOwn) return { color };
  return {
    color: "transparent",
    backgroundImage: `linear-gradient(180deg, ${colors.shine} 12%, ${color} 88%)`,
    backgroundClip: "text",
    WebkitBackgroundClip: "text",
    textShadow: "none",
    ...(shadow ? { filter: "drop-shadow(0 0.03em 0.06em rgba(0, 0, 0, 0.6))" } : {}),
  };
}
