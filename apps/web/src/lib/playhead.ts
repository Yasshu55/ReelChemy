import {
  buildSchedule,
  FPS,
  type KeepSegment,
  mapOutputFrameToSourceFrame,
} from "@reelchemy/edl";

/**
 * Where to stand after the cuts changed: on the same picture, or on the next
 * one that is left if that picture was removed.
 */
export function movePlayhead(
  before: readonly KeepSegment[],
  after: readonly KeepSegment[],
  frame: number,
): number {
  const { ranges, durationInFrames } = buildSchedule(after);
  const last = Math.max(0, durationInFrames - 1);
  const sourceFrame = mapOutputFrameToSourceFrame(buildSchedule(before), frame);
  if (sourceFrame === null) return Math.min(frame, last);
  const range = ranges.find((r) => sourceFrame < r.sourceEndFrame);
  if (!range) return last;
  return (
    range.outputStartFrame + Math.max(0, sourceFrame - range.sourceStartFrame)
  );
}

/** 75 frames becomes "0:02.5". */
export function formatFrame(frame: number): string {
  const tenths = Math.floor((frame * 10) / FPS);
  const minutes = Math.floor(tenths / 600);
  const seconds = Math.floor((tenths % 600) / 10);
  return `${minutes}:${String(seconds).padStart(2, "0")}.${tenths % 10}`;
}
