import type { CaptionStyle } from "./schema.ts";

/** The shapes that a video can have (SPEC.md §4). */
export const FORMATS = {
  vertical: { width: 1080, height: 1920 },
  horizontal: { width: 1920, height: 1080 },
} as const;
export type VideoFormat = keyof typeof FORMATS;
export const VIDEO_FORMATS = Object.keys(FORMATS) as [VideoFormat, ...VideoFormat[]];

/** The format whose shape is nearest. A square picture counts as vertical. */
export const formatOf = ({ width, height }: { width: number; height: number }): VideoFormat =>
  width > height ? "horizontal" : "vertical";

/**
 * How a new project sets its captions. A wide picture is not high, so its
 * captions are lower and smaller, with more words in a line.
 */
export const INITIAL_PLACE: Record<VideoFormat, Pick<CaptionStyle, "positionY" | "fontSize" | "wordsPerLine">> = {
  vertical: { positionY: 72, fontSize: 84, wordsPerLine: 4 },
  horizontal: { positionY: 85, fontSize: 60, wordsPerLine: 5 },
};

/** Moves what the user left as it was to its place in the other format. */
export function moveCaptions(style: CaptionStyle, from: VideoFormat, to: VideoFormat): CaptionStyle {
  const [before, after] = [INITIAL_PLACE[from], INITIAL_PLACE[to]];
  const moved = { ...style };
  for (const field of ["positionY", "fontSize", "wordsPerLine"] as const) {
    if (style[field] === before[field]) moved[field] = after[field];
  }
  return moved;
}
