import type { EdlV1, KeepSegment, WordToken } from "./schema.ts";

/*
 * The one edit schedule (SPEC.md §7.3). Player, export, captions and cues all
 * use it, so a frame can never differ between them.
 */

export const FPS = 30;

/** A run of source frames that plays without a jump. Frame ends are exclusive. */
export interface FrameRange {
  sourceStartFrame: number;
  sourceEndFrame: number;
  outputStartFrame: number;
  /**
   * The keeps inside this range. A range holds several when the cuts between
   * them contain no frame start. Audio still needs these exact bounds.
   */
  keeps: KeepSegment[];
}

export interface Schedule {
  ranges: FrameRange[];
  durationInFrames: number;
}

/** Q(t): the first source frame that starts at or after `ms`. */
export function quantizeMs(ms: number): number {
  return Math.ceil((ms * FPS) / 1_000);
}

/** Builds the schedule from ordered keeps that do not overlap. */
export function buildSchedule(keepSegments: readonly KeepSegment[]): Schedule {
  const ranges: FrameRange[] = [];
  let durationInFrames = 0;
  for (const keep of keepSegments) {
    const sourceStartFrame = quantizeMs(keep.startMs);
    const sourceEndFrame = quantizeMs(keep.endMs);
    if (sourceEndFrame <= sourceStartFrame) continue;

    const previous = ranges.at(-1);
    if (previous?.sourceEndFrame === sourceStartFrame) {
      previous.sourceEndFrame = sourceEndFrame;
      previous.keeps.push(keep);
    } else {
      ranges.push({
        sourceStartFrame,
        sourceEndFrame,
        outputStartFrame: durationInFrames,
        keeps: [keep],
      });
    }
    durationInFrames += sourceEndFrame - sourceStartFrame;
  }
  return { ranges, durationInFrames };
}

/**
 * Output frame shown at a source instant, or null if the instant was removed,
 * is at or past the end, or lies in a keep too short to hold a frame.
 *
 * A keep can start partway through a source frame that the schedule leaves
 * out. Instants there map to the first frame of their own keep.
 */
export function mapSourceMsToOutputFrame(
  schedule: Schedule,
  sourceMs: number,
): number | null {
  for (const range of schedule.ranges) {
    for (const keep of range.keeps) {
      if (sourceMs < keep.startMs || sourceMs >= keep.endMs) continue;
      const containing = Math.floor((sourceMs * FPS) / 1_000);
      const sourceFrame = Math.max(containing, quantizeMs(keep.startMs));
      return range.outputStartFrame + sourceFrame - range.sourceStartFrame;
    }
  }
  return null;
}

/** Source frame shown at an output frame, or null outside the output. */
export function mapOutputFrameToSourceFrame(
  schedule: Schedule,
  outputFrame: number,
): number | null {
  if (!Number.isInteger(outputFrame) || outputFrame < 0) return null;
  for (const range of schedule.ranges) {
    const sourceFrame =
      range.sourceStartFrame + outputFrame - range.outputStartFrame;
    if (sourceFrame < range.sourceEndFrame) return sourceFrame;
  }
  return null;
}

/**
 * A source instant shown by an output frame, or null outside the output.
 *
 * Returns the first whole millisecond in the frame. Frame starts fall between
 * milliseconds, so when a keep ends right after one, this returns the keep's
 * last millisecond instead. Use mapOutputFrameToSourceFrame for exact seeks.
 */
export function mapOutputFrameToSourceMs(
  schedule: Schedule,
  outputFrame: number,
): number | null {
  const sourceFrame = mapOutputFrameToSourceFrame(schedule, outputFrame);
  if (sourceFrame === null) return null;
  const frameStartMs = (sourceFrame * 1_000) / FPS;
  for (const range of schedule.ranges) {
    for (const keep of range.keeps) {
      if (frameStartMs >= keep.startMs && frameStartMs < keep.endMs) {
        return Math.min(Math.ceil(frameStartMs), keep.endMs - 1);
      }
    }
  }
  return null;
}

/** Where a word is heard in the output. `endFrame` is exclusive. */
export interface WordPlacement {
  /** The range it starts in. Words in different ranges have a cut between. */
  rangeIndex: number;
  startFrame: number;
  endFrame: number;
}

/**
 * Places a word at the frame that contains its onset, or at the first part of
 * it that survives. Null if it is deleted or no frame of it is left.
 */
export function placeWord(
  schedule: Schedule,
  word: Pick<WordToken, "startMs" | "endMs" | "deleted">,
): WordPlacement | null {
  if (word.deleted) return null;
  for (const [rangeIndex, range] of schedule.ranges.entries()) {
    for (const keep of range.keeps) {
      const startMs = Math.max(word.startMs, keep.startMs);
      const endMs = Math.min(word.endMs, keep.endMs);
      if (startMs >= endMs) continue;
      const startFrame = mapSourceMsToOutputFrame(schedule, startMs);
      if (startFrame === null) continue;
      const end = range.outputStartFrame + quantizeMs(endMs) - range.sourceStartFrame;
      return { rangeIndex, startFrame, endFrame: Math.max(end, startFrame + 1) };
    }
  }
  return null;
}

/** A cut this close to the end of a word is not heard. */
const CLOSE_MS = 40;

/** How many words that are still said lose a part of their sound to a cut. */
export function countCutWords({ keepSegments, words }: Pick<EdlV1, "keepSegments" | "words">): number {
  const edges = keepSegments.flatMap(({ startMs, endMs }) => [startMs, endMs]);
  return words.filter((word) => !word.deleted && edges.some((edge) => edge > word.startMs + CLOSE_MS && edge < word.endMs - CLOSE_MS)).length;
}

export interface PlacedWord extends WordPlacement {
  word: WordToken;
}

/** The words that are still heard, in order, with their place in the output. */
export function placeWords(edl: Pick<EdlV1, "keepSegments" | "words">): PlacedWord[] {
  const schedule = buildSchedule(edl.keepSegments);
  return edl.words.flatMap((word) => {
    const placed = placeWord(schedule, word);
    return placed ? [{ word, ...placed }] : [];
  });
}
