import { buildSchedule, type EdlV1, placeWords } from "@reelchemy/edl";

/** The music is down when a word begins, and comes back slower than it went. */
const DOWN_FRAMES = 8;
const UP_FRAMES = 15;
/** Two seconds, or a quarter of a short video. */
const END_FRAMES = 60;

/** From 0 to 1 without a corner, so that nobody hears where a ramp starts. */
const ease = (share: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, share)))) / 2;

/** When somebody speaks. A pause too short for the music to come back does not count. */
function speechStretches(edl: Pick<EdlV1, "keepSegments" | "words">): { startFrame: number; endFrame: number }[] {
  const stretches: { startFrame: number; endFrame: number }[] = [];
  for (const { startFrame, endFrame } of placeWords(edl)) {
    const last = stretches.at(-1);
    if (last && startFrame - last.endFrame <= DOWN_FRAMES + UP_FRAMES) last.endFrame = Math.max(last.endFrame, endFrame);
    else stretches.push({ startFrame, endFrame });
  }
  return stretches;
}

/**
 * How loud the music is in every frame of the video, from 0 to 1 (SPEC.md
 * §7.9). Worked out from the edit alone, so that the preview and the export
 * sound the same.
 */
export function planMusic(edl: Pick<EdlV1, "keepSegments" | "words" | "music">): number[] {
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  if (!edl.music) return Array.from({ length: durationInFrames }, () => 0);
  const { volume, duck } = edl.music;
  /** How far the music is down, from 0 to 1. */
  const down = new Float64Array(durationInFrames);
  for (const { startFrame, endFrame } of speechStretches(edl)) {
    const [first, end] = [Math.max(0, startFrame - DOWN_FRAMES), Math.min(durationInFrames, endFrame + UP_FRAMES)];
    for (let frame = first; frame < end; frame += 1) {
      const before = (startFrame - frame) / DOWN_FRAMES;
      const after = (frame + 1 - endFrame) / UP_FRAMES;
      down[frame] = Math.max(down[frame]!, ease(1 - Math.max(before, after, 0)));
    }
  }
  const fade = Math.max(1, Math.min(END_FRAMES, Math.floor(durationInFrames / 4)));
  return Array.from(down, (share, frame) => volume * (1 - duck * share) * ease((durationInFrames - 1 - frame) / fade));
}
