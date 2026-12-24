import type { CaptionStyle } from "@reelchemy/edl";
import { cameraAt, HEIGHT, LAYOUTS, movingInto, type Shot, shotIndexAt, surfaceAt, WIDTH } from "../scenes/stage.ts";
import type { Surface } from "../theme.ts";
import type { Space } from "../typeset.ts";

/** Captions keep clear of the outer 6 % of the picture. */
export const MARGIN = 6;
/** A little less, because widths are planned without a browser. */
const TEXT_WIDTH = ((100 - 2 * MARGIN) / 100) * WIDTH * 0.98;

export interface Placement {
  /** The middle of the text, in percent from the top. */
  center: number;
  height: number;
  surface: Surface;
}

/** Room for two lines of the largest words. */
const speakerHeight = ({ positionY }: CaptionStyle) =>
  Math.min(420, 2 * (Math.min(positionY, 100 - positionY) - MARGIN) * (HEIGHT / 100));

export const spaceFor = (style: CaptionStyle, height = speakerHeight(style)): Space => ({
  fontSize: style.fontSize,
  width: TEXT_WIDTH,
  height,
  uppercase: style.uppercase,
});
export const speakerSpace = (style: CaptionStyle) => spaceFor(style);
export const speakerPlacement = (style: CaptionStyle): Placement => ({
  center: style.positionY,
  height: speakerHeight(style),
  surface: "footage",
});

/**
 * Where the caption goes at a frame. The user decides while the speaker fills
 * the picture. `lastFrame` is the last one of its page, because a word never
 * moves while it is on screen.
 */
export function placeCaption(shots: readonly Shot[], frame: number, style: CaptionStyle, lastFrame = frame): Placement {
  const index = shotIndexAt(shots, frame);
  const layout = shots[index]?.layout ?? "speaker";
  // The face is lower here, so the caption has to be lower too, also if the face is about to move there.
  if (shots[movingInto(shots, lastFrame).index]?.layout === "band") return speakerPlacement({ ...style, positionY: Math.max(style.positionY, 84) });
  if (layout === "cover" || layout === "band") return speakerPlacement(style);
  const { center, height } = LAYOUTS[layout].caption ?? speakerPlacement(style);
  const surface = surfaceAt(cameraAt(shots, frame), WIDTH / 2, (center / 100) * HEIGHT);
  return { center, height, surface };
}
