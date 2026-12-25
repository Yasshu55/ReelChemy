import { buildSchedule, type EdlV1, mapOutputFrameToSourceFrame, quantizeMs } from "@reelchemy/edl";
import { planFilm } from "./scenes/film.ts";
import { getShots } from "./scenes/stage.ts";

/** A hundredth of a pixel is not a cut. */
const TOLERANCE = 0.01;

/**
 * Goes through every frame of an edit and counts those in which an edge cuts a
 * face that is known (SPEC.md §7.7). The rules of the film leave none, so this
 * is the proof for one certain video.
 */
export function countCutFaces(edl: EdlV1): number {
  const { picture } = edl.meta;
  const views = edl.views ?? [];
  if (!picture || views.length === 0) return 0;
  const film = planFilm(edl, getShots(edl));
  const schedule = buildSchedule(edl.keepSegments);
  const starts = views.map(({ startMs }) => quantizeMs(startMs));
  let count = 0;
  for (let frame = 0; frame < schedule.durationInFrames; frame += 1) {
    const source = mapOutputFrameToSourceFrame(schedule, frame) ?? 0;
    const next = starts.findIndex((start) => start > source);
    const { faces } = views[next < 0 ? views.length - 1 : Math.max(0, next - 1)]!;
    const { takes, opacity } = film.takesAt(frame);
    if (opacity === 0) continue;
    const isCut = takes.some(({ box, scale, x, y, isBackdrop }) =>
      !isBackdrop && faces.some((face) => {
        const [left, top] = [x + (face.x / 100) * picture.width * scale, y + (face.y / 100) * picture.height * scale];
        const [right, bottom] = [left + (face.width / 100) * picture.width * scale, top + (face.height / 100) * picture.height * scale];
        const isIn = left >= -TOLERANCE && top >= -TOLERANCE && right <= box.width + TOLERANCE && bottom <= box.height + TOLERANCE;
        const isOut = left >= box.width - TOLERANCE || top >= box.height - TOLERANCE || right <= TOLERANCE || bottom <= TOLERANCE;
        return !isIn && !isOut;
      }));
    if (isCut) count += 1;
  }
  return count;
}
