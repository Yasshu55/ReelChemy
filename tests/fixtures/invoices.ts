// The first Auto Edit short, as a creator would upload it: a stumble, long
// pauses, two figures to compare and a photo of the paperwork. Described in
// invoices/README.md. Later tickets measure their edits against `decisions`.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { normalizeWords, type TranscriptWord } from "../../packages/edl/src/index.ts";
import { analyzeAudio } from "../../workers/media-worker/src/analysis.ts";
import { createMaster } from "../../workers/media-worker/src/master.ts";
import { probeMedia } from "../../workers/media-worker/src/probe.ts";
import { withJobDirectory } from "../../workers/media-worker/src/process.ts";
import { mediaTools } from "./media.ts";

const folder = path.join(import.meta.dirname, "invoices");
export const clipFile = path.join(folder, "clip.mp4");
export const imageFile = path.join(folder, "invoice.png");

export const DURATION_MS = 14_900;

/**
 * What is said, when each phrase starts and when each of its words ends. The
 * ends were measured once, by matching the phrase to its words spoken alone.
 */
export const phrases: { text: string; startMs: number; wordEndsMs: number[] }[] = [
  { text: "Invoices ate my evenings.", startMs: 300, wordEndsMs: [780, 970, 1_260, 1_775] },
  { text: "Every single week.", startMs: 2_675, wordEndsMs: [305, 785, 1_095] },
  { text: "It took me forty,", startMs: 4_270, wordEndsMs: [210, 465, 640, 1_080] },
  { text: "it took me forty minutes per batch.", startMs: 5_600, wordEndsMs: [205, 475, 650, 1_085, 1_585, 1_705, 2_155] },
  { text: "Now it takes ten minutes.", startMs: 8_355, wordEndsMs: [365, 515, 925, 1_135, 1_555] },
  { text: "That's thirty minutes saved.", startMs: 10_360, wordEndsMs: [380, 770, 1_155, 1_705] },
  { text: "I got my evenings back.", startMs: 12_715, wordEndsMs: [180, 420, 760, 1_235, 1_615] },
];

function transcribe(): TranscriptWord[] {
  const heard = phrases.flatMap(({ text, startMs, wordEndsMs }) =>
    text.split(" ").map((word, i) => ({
      text: word,
      startMs: startMs + (wordEndsMs[i - 1] ?? 0),
      endMs: startMs + wordEndsMs[i]!,
      confidence: 0.95,
      isFiller: false,
    })),
  );
  const result = normalizeWords(heard, DURATION_MS);
  if (!result.ok) throw new Error(result.error.message);
  return result.words;
}
/** What a transcription service would return, from w_0001 to w_0032. */
export const words = transcribe();

/** The IDs of a phrase, or of some of its words. */
export function idsOf(phrase: number, from = 0, to = Infinity): string[] {
  const before = phrases.slice(0, phrase).reduce((sum, p) => sum + p.wordEndsMs.length, 0);
  return words.slice(before, before + phrases[phrase]!.wordEndsMs.length).slice(from, to).map(({ id }) => id);
}

/** What a careful editor would decide. The reasons are in the README. */
export const decisions = {
  /** The abandoned start of the next sentence, and nothing else. */
  remove: idsOf(2),
  /** Look like repeats or retakes, but carry the story. */
  keep: [
    { wordIds: idsOf(1), why: "deliberate emphasis" },
    { wordIds: idsOf(4), why: "the contrast to the sentence before, not a retake of it" },
    { wordIds: idsOf(6, 3, 4), why: "calls back to the opening" },
  ],
  /** The figures the speaker gives. All are minutes per batch. */
  facts: {
    before: { value: 40, unit: "minutes", wordIds: idsOf(3, 3, 5) },
    after: { value: 10, unit: "minutes", wordIds: idsOf(4, 3, 5) },
    saved: { value: 30, unit: "minutes", wordIds: idsOf(5, 1, 3) },
  },
  /** One strongest phrase per thought. Most are not the first words. */
  focus: [idsOf(0, 2, 4), idsOf(1, 1, 3), idsOf(3, 3, 5), idsOf(4, 3, 5), idsOf(5, 1, 4), idsOf(6, 3, 5)],
  /** Of those, the expressive ones that suit handwriting. Never a figure. */
  script: [idsOf(0, 2, 4), idsOf(6, 3, 5)],
  /** Who fills the picture, by first and last word of each beat. */
  beats: [
    { from: idsOf(0)[0]!, to: idsOf(0).at(-1)!, layout: "speaker" },
    { from: idsOf(1)[0]!, to: idsOf(1).at(-1)!, layout: "split" },
    { from: idsOf(3)[0]!, to: idsOf(5).at(-1)!, layout: "graphic" },
    { from: idsOf(6)[0]!, to: idsOf(6).at(-1)!, layout: "speaker" },
  ],
} as const;

let ingested: ReturnType<typeof ingest> | undefined;

function ingest() {
  const { signal } = new AbortController();
  return withJobDirectory(async (directory) => {
    const info = await probeMedia(mediaTools, clipFile, { signal });
    const made = await createMaster(mediaTools, clipFile, info, directory, { signal });
    return {
      analysis: await analyzeAudio(mediaTools, made.audioFile, info.durationMs, { signal }),
      master: await readFile(made.masterFile),
      audio: await readFile(made.audioFile),
    };
  });
}

/** Runs the clip through the real ingest code, once per process. */
export const ingestInvoices = () => (ingested ??= ingest());
