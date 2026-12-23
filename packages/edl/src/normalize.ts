import { z } from "zod";
import {
  type TranscriptInputWord,
  TranscriptInputWordSchema,
  type TranscriptWord,
} from "./schema.ts";

export type TimingErrorCode =
  /** The input breaks the adapter contract. */
  | "invalid_input"
  /** The transcript has words but no times at all. */
  | "no_timing"
  /** Known times are out of order, reversed or outside the source. */
  | "contradictory_anchors"
  /** Fewer than 1 ms is available for each word. */
  | "insufficient_time";

export interface TimingError {
  code: TimingErrorCode;
  /** First affected word, or null when the whole input is affected. */
  wordIndex: number | null;
  message: string;
}

export type NormalizeResult =
  | { ok: true; words: TranscriptWord[] }
  | { ok: false; error: TimingError };

function fail(
  code: TimingErrorCode,
  wordIndex: number | null,
  message: string,
): NormalizeResult {
  return { ok: false, error: { code, wordIndex, message } };
}

/** IDs depend only on word order, so the same transcript always gets the same. */
function wordId(index: number): string {
  return `w_${String(index + 1).padStart(4, "0")}`;
}

/**
 * Repairs adapter timestamps by the rules in SPEC.md §7.2. Known times are
 * kept, except where two measured words overlap and share the overlap.
 */
export function normalizeWords(
  input: readonly TranscriptInputWord[],
  sourceDurationMs: number,
): NormalizeResult {
  const parsed = z.array(TranscriptInputWordSchema).safeParse(input);
  if (!parsed.success || !Number.isInteger(sourceDurationMs) || sourceDurationMs <= 0) {
    const index = parsed.error?.issues[0]?.path[0];
    return fail(
      "invalid_input",
      typeof index === "number" ? index : null,
      "transcript words or duration break the adapter contract",
    );
  }
  const words = parsed.data;
  if (words.length === 0) return { ok: true, words: [] };
  if (words.every((word) => word.startMs === null && word.endMs === null)) {
    return fail("no_timing", null, "no word has a time");
  }

  const spans = words.map(({ startMs, endMs }) => ({ startMs, endMs }));

  // 1. Two fully measured neighbors that overlap meet at its midpoint.
  for (let i = 1; i < spans.length; i++) {
    const left = spans[i - 1];
    const right = spans[i];
    if (!left || !right) continue;
    if (left.startMs === null || left.endMs === null) continue;
    if (right.startMs === null || right.endMs === null) continue;
    if (right.startMs >= left.endMs) continue;
    const overlapEnd = Math.min(left.endMs, right.endMs);
    const middle = Math.floor((right.startMs + overlapEnd) / 2);
    if (
      right.startMs < left.startMs ||
      middle <= left.startMs ||
      right.endMs <= middle
    ) {
      return fail(
        "contradictory_anchors",
        i,
        "overlapping words cannot both keep a positive length",
      );
    }
    left.endMs = middle;
    right.startMs = middle;
  }

  // 2. Every known time must now be in order and inside the source.
  let latest = 0;
  for (const [index, { startMs, endMs }] of spans.entries()) {
    const reversed = startMs !== null && endMs !== null && endMs <= startMs;
    for (const time of [startMs, endMs]) {
      if (time === null) continue;
      if (reversed || time < latest || time > sourceDurationMs) {
        return fail(
          "contradictory_anchors",
          index,
          "known times are out of order or outside the source",
        );
      }
      latest = time;
    }
  }

  // 3. Fill each run of missing times between its known boundaries.
  for (let first = 0; first < spans.length; first++) {
    const start = spans[first];
    if (!start || (start.startMs !== null && start.endMs !== null)) continue;

    // The run ends at the first word whose end is known, or just before a word
    // whose start is known.
    let last = first;
    while (
      spans[last]?.endMs === null &&
      last + 1 < spans.length &&
      spans[last + 1]?.startMs === null
    ) {
      last++;
    }
    const from = start.startMs ?? spans[first - 1]?.endMs ?? 0;
    const to =
      spans[last]?.endMs ?? spans[last + 1]?.startMs ?? sourceDurationMs;
    const count = last - first + 1;
    if (to - from < count) {
      return fail(
        "insufficient_time",
        first,
        `${count} word(s) must fit in ${to - from} ms`,
      );
    }
    for (let k = 0; k < count; k++) {
      const span = spans[first + k];
      if (!span) continue;
      span.startMs = from + Math.floor(((to - from) * k) / count);
      span.endMs = from + Math.floor(((to - from) * (k + 1)) / count);
    }
    first = last;
  }

  return {
    ok: true,
    words: words.map((word, index): TranscriptWord => {
      const { startMs, endMs } = spans[index] ?? {};
      if (typeof startMs !== "number" || typeof endMs !== "number") {
        throw new Error(`word ${index} was not repaired`);
      }
      return {
        id: wordId(index),
        text: word.text,
        startMs,
        endMs,
        confidence: word.confidence,
        isFiller: word.isFiller,
        timing:
          word.startMs === null || word.endMs === null
            ? "interpolated"
            : "measured",
      };
    }),
  };
}
