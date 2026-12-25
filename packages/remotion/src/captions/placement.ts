import type { CaptionStyle } from "@reelchemy/edl";
import { cameraAt, movingInto, shotIndexAt, type Shots, type Stage, surfaceAt } from "../scenes/stage.ts";
import type { Surface } from "../theme.ts";
import type { Space } from "../typeset.ts";

/** Captions keep clear of the outer 6 % of the picture. */
export const MARGIN = 6;
/** A little less, because widths are planned without a browser. */
const PLANNED_SHARE = 0.98;

export interface Placement {
  /** The middle of the text, in percent from the top. */
  center: number;
  height: number;
  /** What stays free on each side, in percent of the width. */
  left: number;
  right: number;
  surface: Surface;
}

/** Room for two lines of the largest words. */
const speakerHeight = ({ positionY }: CaptionStyle, stage: Stage) =>
  Math.min(420, 2 * (Math.min(positionY, 100 - positionY) - MARGIN) * (stage.height / 100));

export const speakerPlacement = (style: CaptionStyle, stage: Stage): Placement => ({
  center: style.positionY,
  height: speakerHeight(style, stage),
  left: MARGIN,
  right: MARGIN,
  surface: "footage",
});
export const spaceFor = (style: CaptionStyle, stage: Stage, { left, right, height }: Placement): Space => ({
  fontSize: style.fontSize,
  width: ((100 - left - right) / 100) * stage.width * PLANNED_SHARE,
  height,
  uppercase: style.uppercase,
});
export const speakerSpace = (style: CaptionStyle, stage: Stage) => spaceFor(style, stage, speakerPlacement(style, stage));

/**
 * Where the caption goes at a frame. The user decides while the speaker fills
 * the picture. `lastFrame` is the last one of its page, because a word never
 * moves while it is on screen.
 */
export function placeCaption(shots: Shots, frame: number, style: CaptionStyle, lastFrame = frame): Placement {
  const { stage } = shots;
  const index = shotIndexAt(shots, frame);
  const layout = shots[index]?.layout ?? "speaker";
  // The face is lower here, so the caption has to be lower too, also if the face is about to move there.
  // On paper it stays, because white letters cannot be read there before the picture has arrived.
  if (!stage.layouts[layout].caption && shots[movingInto(shots, lastFrame).index]?.layout === "band") {
    const { center, left, right } = stage.bandCaption;
    return { ...speakerPlacement({ ...style, positionY: Math.max(style.positionY, center) }, stage), left, right };
  }
  if (layout === "cover" || layout === "band") return speakerPlacement(style, stage);
  const beside = speakerPlacement(style, stage);
  const { center, height } = stage.layouts[layout].caption ?? beside;
  const surface = surfaceAt(cameraAt(shots, frame), stage.width / 2, (center / 100) * stage.height);
  return { ...beside, center, height, surface };
}
