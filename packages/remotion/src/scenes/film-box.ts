import type { EdlV1, Scene } from "@reelchemy/edl";
import { DESIGN_FONT, NARROW_FONT, SCRIPT_FONT } from "../font-names.ts";
import type { GraphicProps } from "../graphic/contract.ts";
import { textColors } from "../theme.ts";
import { type Box, stageOf } from "./stage.ts";

/** Where the film of a generated graphic goes. A film has even sides. */
export function filmBox({ x, y, width, height }: Box): Box {
  const even = (value: number) => Math.floor(value / 2) * 2;
  return { x: Math.round(x), y: Math.round(y), width: even(width), height: even(height) };
}

/** What a drawing for this layout gets to know of the look of the video (SPEC.md §7.10). */
export function graphicLook(edl: Pick<EdlV1, "meta" | "style" | "captionStyle">, layout: Scene["layout"]): Pick<GraphicProps, "width" | "height" | "colors" | "fonts"> {
  const { graphic, theme, panel } = stageOf(edl.meta, edl.style).layouts[layout];
  const { width, height } = filmBox(graphic);
  const { colors } = theme;
  return {
    width, height,
    colors: {
      background: panel ? (theme.graphics.onSheet.sheet ?? colors.sheet) : colors.paper,
      text: colors.ink, muted: colors.muted, accent: textColors(edl.captionStyle, "paper", theme).focus,
      line: colors.line, card: colors.sheet, second: colors.bar,
    },
    fonts: { main: DESIGN_FONT, hand: SCRIPT_FONT, narrow: NARROW_FONT },
  };
}
