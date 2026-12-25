import { chooseEmphasis } from "./emphasis.ts";
import { FORMATS, INITIAL_PLACE, type VideoFormat } from "./format.ts";
import {
  type Analysis,
  AnalysisSchema,
  DEFAULT_PADDING_MS,
  type CaptionStyle,
  type EdlV1,
  EdlV1Schema,
  type KeepSegment,
  MAX_WORD_LENGTH,
  MIN_SILENCE_THRESHOLD_MS,
  type SeenShot,
  type TranscriptWord,
  type WordToken,
} from "./schema.ts";
import { buildSchedule, FPS } from "./timeline.ts";

interface Interval {
  startMs: number;
  endMs: number;
}

/**
 * How tightly pauses are cut. The numbers go into the document, so a project
 * keeps what it was made with.
 */
export const PACES = {
  /** Takes out waiting, and leaves breath. */
  gentle: { silenceThresholdMs: 350, paddingMs: 120 },
  tight: { silenceThresholdMs: MIN_SILENCE_THRESHOLD_MS, paddingMs: DEFAULT_PADDING_MS },
} as const;
export type Pace = keyof typeof PACES;
/** From this padding on, a tiny cut is not made. It saves nothing and can be heard. */
const GENTLE_PADDING_MS = 100;
const MIN_CUT_MS = 100;

/** Sorts intervals and joins those that overlap or touch. */
function union(intervals: readonly Interval[]): Interval[] {
  const joined: Interval[] = [];
  const sorted = [...intervals].sort((a, b) => a.startMs - b.startMs);
  for (const { startMs, endMs } of sorted) {
    const previous = joined.at(-1);
    if (previous && startMs <= previous.endMs) {
      previous.endMs = Math.max(previous.endMs, endMs);
    } else {
      joined.push({ startMs, endMs });
    }
  }
  return joined;
}

/** Returns the parts of `from` that no interval in `removed` covers. */
function subtract(
  from: readonly Interval[],
  removed: readonly Interval[],
): Interval[] {
  const cuts = union(removed);
  return from.flatMap(({ startMs, endMs }) => {
    const parts: Interval[] = [];
    let cursor = startMs;
    for (const cut of cuts) {
      if (cut.endMs <= cursor || cut.startMs >= endMs) continue;
      if (cut.startMs > cursor) {
        parts.push({ startMs: cursor, endMs: cut.startMs });
      }
      cursor = cut.endMs;
    }
    if (cursor < endMs) parts.push({ startMs: cursor, endMs });
    return parts;
  });
}

function toKeepSegments(intervals: readonly Interval[]): KeepSegment[] {
  return intervals.map(({ startMs, endMs }) => ({
    id: `seg_${startMs}_${endMs}`,
    startMs,
    endMs,
  }));
}

function hasNoFrames(intervals: readonly Interval[]): boolean {
  return buildSchedule(toKeepSegments(intervals)).durationInFrames === 0;
}

export interface CutInputs {
  words: readonly Pick<WordToken, "startMs" | "endMs" | "deleted">[];
  silences: Analysis["silences"];
  sourceDurationMs: number;
  silenceThresholdMs: number;
  paddingMs: number;
  manualCuts: readonly Interval[];
  /** Silences that stay, however long they are. */
  protectedGaps?: readonly Interval[] | undefined;
}

/** Cuts from silences and deleted words, before manual segment cuts. */
function automaticCuts(inputs: Omit<CutInputs, "manualCuts">): Interval[] {
  const deleted = inputs.words.filter((word) => word.deleted);
  const retained = inputs.words.filter((word) => !word.deleted);
  const isProtected = (silence: Interval) =>
    inputs.protectedGaps?.some(
      (gap) => gap.startMs === silence.startMs && gap.endMs === silence.endMs,
    );
  const silences = subtract(
    union(
      inputs.silences.filter(
        (silence) =>
          silence.endMs - silence.startMs >= inputs.silenceThresholdMs &&
          !isProtected(silence),
      ),
    ),
    retained,
  );

  return union([...silences, ...deleted]).flatMap((cut) => {
    // Padding protects retained audio next to a silence, so the edges of the
    // source need none. It stops at a deleted word: that word is removed in
    // full, and no sliver of silence is left beside it.
    const inside = deleted.filter(
      (word) => word.startMs < cut.endMs && word.endMs > cut.startMs,
    );
    const firstDeleted = Math.min(...inside.map((word) => word.startMs));
    const lastDeleted = Math.max(...inside.map((word) => word.endMs));
    const startMs =
      cut.startMs === 0
        ? 0
        : Math.min(cut.startMs + inputs.paddingMs, firstDeleted);
    const endMs =
      cut.endMs === inputs.sourceDurationMs
        ? cut.endMs
        : Math.max(cut.endMs - inputs.paddingMs, lastDeleted);
    const isTiny = inside.length === 0 && inputs.paddingMs >= GENTLE_PADDING_MS && endMs - startMs < MIN_CUT_MS;
    return endMs > startMs && !isTiny ? [{ startMs, endMs }] : [];
  });
}

/**
 * Derives the keeps from the evidence and the edits (SPEC.md §7.3). The result
 * is empty or has no frames when the edits remove everything. The caller
 * decides what that means.
 *
 * If silence alone would erase the source, silences are ignored, so an
 * all-silent clip stays playable through later edits.
 */
export function deriveKeepSegments(inputs: CutInputs): KeepSegment[] {
  const source = [{ startMs: 0, endMs: inputs.sourceDurationMs }];
  let kept = subtract(source, automaticCuts(inputs));
  if (hasNoFrames(kept)) {
    const words = inputs.words.map((word) => ({ ...word, deleted: false }));
    const silenceOnly = automaticCuts({ ...inputs, words });
    if (hasNoFrames(subtract(source, silenceOnly))) kept = source;
  }
  return toKeepSegments(subtract(kept, inputs.manualCuts));
}

/** Fits vendor text to the caption limit without splitting a character. */
function toCaptionText(text: string): string {
  return text
    .slice(0, MAX_WORD_LENGTH)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trim();
}

/** The look of a new project. The schema's defaults belong to older ones. */
const INITIAL_STYLE: Omit<CaptionStyle, keyof (typeof INITIAL_PLACE)["vertical"]> = {
  preset: "signature",
  textColor: "#FFFFFF",
  highlightColor: "#F5A742",
  uppercase: false,
};

/**
 * Builds the first EDL from repaired words and detector output. Measured
 * fillers start deleted. Fillers with estimated times never do, because the
 * cut could remove real speech.
 *
 * Throws if the inputs break their contracts.
 */
export function compileInitialEdl(
  transcript: readonly TranscriptWord[],
  evidence: Analysis,
  pace: Pace = "tight",
  { format = "vertical", picture, shots }: { format?: VideoFormat; picture?: EdlV1["meta"]["picture"]; shots?: readonly SeenShot[] | undefined } = {},
): EdlV1 {
  const analysis = AnalysisSchema.parse(evidence);
  const settings = {
    ...PACES[pace],
    manualCuts: [],
  };

  let words: WordToken[] = transcript.map((word) => ({
    ...word,
    text: toCaptionText(word.text),
    deleted: word.isFiller && word.timing === "measured",
    emphasis: "none",
  }));
  let keepSegments = deriveKeepSegments({ ...analysis, ...settings, words });
  if (hasNoFrames(keepSegments)) {
    words = words.map((word) => ({ ...word, deleted: false }));
    keepSegments = toKeepSegments([
      { startMs: 0, endMs: analysis.sourceDurationMs },
    ]);
  }

  const emphasis = chooseEmphasis(words);
  return EdlV1Schema.parse({
    version: 1,
    meta: {
      fps: FPS,
      ...FORMATS[format],
      sourceDurationMs: analysis.sourceDurationMs,
      ...(picture ? { picture } : {}),
    },
    ...settings,
    keepSegments,
    words: words.map((word) => ({
      ...word,
      emphasis: emphasis.get(word.id) ?? "none",
    })),
    captionStyle: { ...INITIAL_STYLE, ...INITIAL_PLACE[format] },
    ...(picture && shots?.length ? { views: shots.map((shot) => ({ id: `view_${shot.startMs}`, ...shot, show: "all" })) } : {}),
  });
}
