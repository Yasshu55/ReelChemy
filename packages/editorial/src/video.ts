import { type Analysis, type EdlV1, endsSentence, extractFacts, formatOf, gapId, placeWords, RegionSchema } from "@reelchemy/edl";
import { z } from "zod";
import type { Graphic } from "./plan.ts";

/*
 * What a model is told about a video (SPEC.md §7.8). Everything in it is data
 * from the user, so it goes to the model as JSON and never as instructions.
 */

/** What a model saw in a picture: its content, and the spots worth pointing at. */
export const SeenSchema = z.strictObject({
  shows: z.string().trim().min(1).max(400),
  marks: z.array(z.strictObject({ what: z.string().trim().min(1).max(100), region: RegionSchema })).max(8),
});
export type Seen = z.infer<typeof SeenSchema>;

export interface PlanImage {
  id: string;
  description: string;
  width: number;
  height: number;
  /** Null or missing if no model has looked at it. */
  seen?: Seen | null;
  /** From a library, so it proves nothing. */
  isStock?: boolean;
}

/** Shorter pauses are not worth a decision. */
const MIN_GAP_MS = 300;
/** A long sentence is divided after a comma, or it would look like several. */
const LONG_LINE_WORDS = 16;
const MAX_LINE_WORDS = 40;
const seconds = (ms: number) => Math.round(ms / 100) / 10;

/** Short names are copied without mistakes, unlike UUIDs. */
export const imageName = (index: number) => `image_${index + 1}`;
export const markName = (index: number) => `mark_${index + 1}`;

export function describeVideo(edl: EdlV1, analysis: Analysis, images: readonly PlanImage[]) {
  const heard = placeWords(edl).map(({ word }) => word);
  const isHeard = new Set(heard.map(({ id }) => id));
  const gaps = analysis.silences.filter(({ startMs, endMs }) => endMs - startMs >= MIN_GAP_MS);
  const isKept = (ms: number) => edl.keepSegments.some(({ startMs, endMs }) => startMs <= ms && ms < endMs);

  type Item = (string | number)[];
  const lines: { seconds: number; words: Item[] }[] = [];
  let items: Item[] = [];
  let [spokenMs, count] = [0, 0];
  const endLine = () => {
    if (items.length > 0) lines.push({ seconds: seconds(spokenMs), words: items });
    [items, spokenMs, count] = [[], 0, 0];
  };
  const addGaps = (beforeMs: number) => {
    for (let gap = gaps[0]; gap && (gap.startMs + gap.endMs) / 2 < beforeMs; gap = gaps[0]) {
      gaps.shift();
      const middle = (gap.startMs + gap.endMs) / 2;
      items.push([gapId(gap), seconds(gap.endMs - gap.startMs), isKept(middle) ? "kept" : "cut"]);
    }
  };
  for (const word of edl.words) {
    addGaps(word.startMs);
    const chosen = word.userSet ?? [];
    const isRemoved = !isHeard.has(word.id);
    const notes = [
      isRemoved ? "removed" : "",
      word.isFiller ? "filler" : "",
      word.timing === "interpolated" ? "estimated time" : "",
      word.emphasis === "none" ? "" : word.emphasis,
      word.lettering === "script" ? "script" : "",
      chosen.includes("deleted") ? "user cut choice" : "",
      chosen.includes("emphasis") || chosen.includes("lettering") ? "user styled" : "",
    ].filter(Boolean);
    items.push([word.id, word.text, ...notes]);
    spokenMs += word.endMs - word.startMs;
    count += 1;
    const isDivided = count >= LONG_LINE_WORDS && word.text.endsWith(",");
    if (endsSentence(word.text) || isDivided || count >= MAX_LINE_WORDS) endLine();
  }
  addGaps(Infinity);
  // A pause at the end belongs to the last line.
  const last = lines.at(-1);
  if (count === 0 && last) last.words.push(...items);
  else endLine();

  const textOf = new Map(edl.words.map(({ id, text }) => [id, text]));
  return {
    format: formatOf(edl.meta),
    lines,
    facts: extractFacts(heard).map(({ id, value, unit, per, wordIds }) => ({
      id,
      value,
      unit,
      ...(per === null ? {} : { per }),
      says: wordIds.map((wordId) => textOf.get(wordId)).join(" "),
    })),
    images: images.map(({ description, width, height, seen, isStock }, index) => ({
      id: imageName(index),
      ...(isStock ? { shows: `library footage: ${description}` } : { shows: description }),
      ...(seen ? { seen: seen.shows } : {}),
      size: `${width}x${height}`,
      ...(seen?.marks.length ? { marks: seen.marks.map(({ what }, mark) => [markName(mark), what]) } : {}),
    })),
    ...(edl.scenes ? { scenes: withNames(edl.scenes, images) } : {}),
  };
}

/** What a model is told about a graphic whose request is gone. */
const DRAWN = "a drawing that was made for this scene";

/** Replaces the IDs of the images by their short names, and leaves out the sounds of old scenes. */
export function withNames<T>(value: T, images: readonly PlanImage[], graphics: readonly Graphic[] = []): T {
  const names = new Map(images.map(({ id }, index) => [id, imageName(index)]));
  return JSON.parse(JSON.stringify(value), function (this: { kind?: unknown }, key, item: unknown) {
    if (key === "sound" || key === "timing") return undefined;
    if (key !== "assetId" || typeof item !== "string") return item;
    if (this.kind !== "generated") return names.get(item) ?? "removed image";
    // A model asks for a graphic by what it shows, and never by its ID.
    Object.assign(this, { shows: graphics.find(({ assetId }) => assetId === item)?.shows ?? DRAWN });
    return undefined;
  }) as T;
}

/** A careful guess. Most scripts other than Latin need about a token a letter. */
export function estimateTokens(text: string): number {
  const other = text.match(/[^\p{ASCII}]/gu)?.length ?? 0;
  return Math.ceil((text.length - other) / 3.2 + other);
}
