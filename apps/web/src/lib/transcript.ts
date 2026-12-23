import type { EdlV1, KeepSegment, WordToken } from "@reelchemy/edl";

/** One part of the source, with the words spoken in it. */
export interface TranscriptRow extends KeepSegment {
  /** Removed by hand as a whole. */
  cut: boolean;
  words: WordToken[];
}

const overlap = (a: KeepSegment, b: WordToken) =>
  Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs);

/**
 * Every part in order, kept or cut by hand, with every word exactly once. A
 * removed word lies in no part, so it is shown with the part before it.
 */
export function getTranscriptRows(
  edl: Pick<EdlV1, "keepSegments" | "manualCuts" | "words">,
): TranscriptRow[] {
  const rows = [
    ...edl.keepSegments.map((segment) => ({ ...segment, cut: false })),
    ...edl.manualCuts.map((segment) => ({ ...segment, cut: true })),
  ]
    .map((segment): TranscriptRow => ({ ...segment, words: [] }))
    .sort((a, b) => a.startMs - b.startMs || Number(a.cut) - Number(b.cut));
  for (const word of edl.words) {
    let best = rows.findLast((row) => row.startMs <= word.startMs) ?? rows[0];
    let most = 0;
    for (const row of rows) {
      const shared = overlap(row, word);
      if (shared > most) [best, most] = [row, shared];
    }
    best?.words.push(word);
  }
  return rows;
}
