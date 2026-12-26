import { z } from "zod";
import type { Style, StyleBeat } from "./style.ts";
import type { WordToken } from "./schema.ts";

/*
 * What code can measure in a reference video (SPEC.md §6.10), without a model:
 * how long shots are, how often the speaker is alone, and how the captions
 * that are part of the picture are set. Letters are never read. A line counts
 * as a caption only if its words are as wide as the words that are spoken at
 * that moment.
 */

/** A line that looks like print in one frame. In percent of the picture. */
export interface SeenLine {
  y: number;
  height: number;
  x: number;
  width: number;
  /** The widest empty places in it, widest first. */
  gaps: { x: number; width: number }[];
}
/** What was seen in one frame. */
export interface TextSample {
  ms: number;
  lines: SeenLine[];
}
interface Span {
  startMs: number;
  endMs: number;
}
type Heard = Pick<WordToken, "text" | "startMs" | "endMs">;

const count = z.int().nonnegative();
const share = z.number().min(0).max(1);
const percent = z.number().min(0).max(100);
export const ReferenceMeasuresSchema = z.strictObject({
  durationMs: z.int().positive(),
  picture: z.strictObject({ width: z.int().positive().max(8_192), height: z.int().positive().max(8_192) }),
  shots: count,
  /** In seconds. */
  shotLength: z.strictObject({ shortest: z.number().nonnegative(), median: z.number().nonnegative(), longest: z.number().nonnegative() }),
  cutsPerMinute: z.number().nonnegative(),
  /** The share of the time in which one person is seen and no print but captions. */
  speakerAlone: share,
  wordsPerMinute: z.number().nonnegative().nullable(),
  /** Null if no line follows the speech. Then nobody measured it. */
  captions: z
    .strictObject({
      /** The share of the frames with speech in which one was found. */
      seen: share,
      wordsPerLine: z.number().min(1).max(12),
      mostWordsPerLine: z.int().min(1).max(12),
      lines: z.int().min(1).max(4),
      /** The middle, and the height of the small letters, from the top and in percent of the picture. */
      center: percent,
      letterHeight: percent,
    })
    .nullable(),
});
export type ReferenceMeasures = z.infer<typeof ReferenceMeasuresSchema>;

const median = (values: readonly number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length === 0 ? 0 : (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2;
};
const round = (value: number, digits: number) => Number(value.toFixed(digits));

/* -------------------------------- Captions -------------------------------- */

const MAX_WORDS = 8;
/** Between two words, in letters. */
const SPACE = 0.55;
/** A line fits words if it is as wide as they are, and if its words are, each. */
const FITS = { width: 0.09, words: 0.14 };
/** This much of the speech must have captions, and this many frames. */
const LEAST = { seen: 0.35, frames: 4 };
/** And this much more than the words of another moment explain. */
const BETTER = 1.4;
/** Captions stay on the screen a little longer than their words. */
const LINGERS_MS = 700;

/** About how wide a word is, in letters of usual width. */
export function widthOf(text: string): number {
  let width = 0;
  for (const letter of text.normalize("NFC")) {
    if (/\p{M}/u.test(letter)) continue;
    width += /[iljtfI.,:;'’!|()]/.test(letter) ? 0.55 : /[mwMW@]/.test(letter) ? 1.45 : 1;
  }
  return Math.max(0.5, width);
}

/** Whether the widest gaps of a line lie where these words would end. */
function hasWords({ x, width, gaps }: SeenLine, widths: readonly number[]): boolean {
  if (widths.length === 1) return true;
  const chosen = gaps.slice(0, widths.length - 1).toSorted((a, b) => a.x - b.x);
  if (chosen.length < widths.length - 1) return false;
  const seen = [...chosen.map((gap) => gap.x), x + width].map((end, index) => end - (index === 0 ? x : chosen[index - 1]!.x + chosen[index - 1]!.width));
  const [allSeen, allSaid] = [seen, widths].map((values) => values.reduce((sum, value) => sum + value, 0)) as [number, number];
  return seen.reduce((sum, value, index) => sum + Math.abs(value / allSeen - widths[index]! / allSaid), 0) <= FITS.words * 2;
}

/** The runs of words around this moment, with their widths. */
function runsAt(words: readonly (Heard & { width: number })[], ms: number): number[][] {
  const now = words.findLastIndex(({ startMs }) => startMs <= ms);
  if (now < 0 || ms > words[now]!.endMs + LINGERS_MS) return [];
  const runs: number[][] = [];
  for (let first = Math.max(0, now - MAX_WORDS + 1); first <= now; first += 1) {
    for (let last = now; last < Math.min(words.length, first + MAX_WORDS); last += 1) runs.push(words.slice(first, last + 1).map(({ width }) => width));
  }
  return runs;
}
const lengthOf = (widths: readonly number[]) => widths.reduce((sum, width) => sum + width, 0) + SPACE * (widths.length - 1);

interface Found {
  ms: number;
  line: SeenLine;
  words: number;
}

/** The lines that fit the speech with letters of one size. */
function follow(samples: readonly TextSample[], words: readonly (Heard & { width: number })[]): Found[] {
  const candidates = samples.flatMap(({ ms, lines }) => {
    const runs = runsAt(words, ms);
    // Captions stand in the middle.
    return lines.filter(({ x, width }) => Math.abs(x + width / 2 - 50) < 12).flatMap((line) => runs.filter((run) => hasWords(line, run)).map((run) => ({ ms, line, words: run.length, letter: line.width / lengthOf(run) })));
  });
  let best: Found[] = [];
  // Every candidate names a size of letters. The one that explains the most frames wins.
  for (const letter of new Set(candidates.map((one) => Number(one.letter.toPrecision(2))))) {
    const found = new Map<number, Found & { off: number }>();
    for (const one of candidates) {
      const off = Math.abs(one.letter / letter - 1);
      const known = found.get(one.ms);
      if (off <= FITS.width && (!known || off < known.off)) found.set(one.ms, { ms: one.ms, line: one.line, words: one.words, off });
    }
    if (found.size > best.length) best = [...found.values()].map(({ off: _, ...one }) => one);
  }
  return best;
}

/** Captions that are part of the picture. */
export function findCaptions(samples: readonly TextSample[], heard: readonly Heard[]): { found: Found[]; measures: ReferenceMeasures["captions"] } {
  const none = { found: [], measures: null };
  const words = heard.map((word) => ({ ...word, width: widthOf(word.text) }));
  const spoken = samples.filter(({ ms }) => runsAt(words, ms).length > 0);
  if (words.length === 0 || spoken.length < LEAST.frames) return none;
  const all = follow(spoken, words);
  // They keep their place. A title somewhere else fits now and then by chance.
  const middleOf = ({ line }: Found) => line.y + line.height / 2;
  const height = median(all.map(({ line }) => line.height));
  const place = median(all.map(middleOf));
  const found = all.filter((one) => Math.abs(middleOf(one) - place) <= Math.max(6, height * 3));
  if (found.length < LEAST.frames || found.length / spoken.length < LEAST.seen) return none;
  // The same lines with the words of other moments: what chance alone explains.
  const shifted = words.map((word, index) => ({ ...word, width: words[(index + Math.ceil(words.length / 2)) % words.length]!.width }));
  if (words.length > 2 * MAX_WORDS && found.length < BETTER * follow(spoken, shifted).length) return none;
  // A title that stays is no caption, however well it fits.
  if (new Set(found.map(({ line }) => Math.round(line.width / 3))).size < 3) return none;

  const byTime = new Map(spoken.map((sample) => [sample.ms, sample.lines]));
  const lines = found.map(({ ms, line }) => {
    const rows = byTime.get(ms)!.filter((other) => Math.abs(other.height / line.height - 1) < 0.35 && Math.abs(other.y - line.y) < line.height * 5);
    // One line can be found twice, by its letters and by their outline.
    return rows.toSorted((a, b) => a.y - b.y).filter((row, index, sorted) => index === 0 || row.y - sorted[index - 1]!.y > line.height * 0.8).length;
  });
  const perLine = found.map((one) => one.words);
  return {
    found,
    measures: {
      seen: round(found.length / spoken.length, 2),
      wordsPerLine: round(perLine.reduce((sum, value) => sum + value, 0) / perLine.length, 1),
      // One line in ten, so that a single wrong one does not count.
      mostWordsPerLine: perLine.toSorted((a, b) => b - a)[Math.floor(perLine.length / 10)]!,
      lines: Math.min(4, Math.max(1, Math.round(median(lines)))),
      center: round(median(found.map(middleOf)), 1),
      letterHeight: round(height, 1),
    },
  };
}

/* --------------------------------- Shots ---------------------------------- */

/** The shots between the cuts. */
export function shotsBetween(cutsMs: readonly number[], durationMs: number): Span[] {
  const starts = [0, ...cutsMs.filter((ms) => ms > 0 && ms < durationMs)];
  return starts.map((startMs, index) => ({ startMs, endMs: starts[index + 1] ?? durationMs }));
}

/** Print has to stay for two frames that follow each other. A single one can be a pattern in the picture. */
function hasGraphic(samples: readonly TextSample[], index: number, captions: ReadonlyMap<number, SeenLine>, usual: SeenLine | undefined): boolean {
  const others = ({ ms, lines }: TextSample) => {
    // Where the others are, a caption that was not recognized is still a caption.
    const caption = captions.get(ms) ?? usual;
    return lines.filter((line) => !caption || Math.abs(line.y - caption.y) > caption.height * 5);
  };
  const near = [samples[index - 1], samples[index + 1]].flatMap((sample) => (sample ? others(sample) : []));
  return others(samples[index]!).some((line) => near.some((other) => Math.abs(other.y - line.y) < 2 && Math.abs(other.x - line.x) < 4));
}

export interface ReferenceEvidence {
  durationMs: number;
  picture: { width: number; height: number };
  /** Where the picture changes at once. */
  cutsMs: readonly number[];
  /** Who is seen when. */
  people: readonly (Span & { faces: readonly unknown[] })[];
  samples: readonly TextSample[];
  words: readonly Heard[];
}

export function measureReference({ durationMs, picture, cutsMs, people, samples, words }: ReferenceEvidence): { measures: ReferenceMeasures; captionedMs: number[] } {
  const shots = shotsBetween(cutsMs, durationMs);
  const lengths = shots.map(({ startMs, endMs }) => (endMs - startMs) / 1_000);
  const { found, measures: captions } = findCaptions(samples, words);
  const lineAt = new Map(found.map(({ ms, line }) => [ms, line]));
  const usual = found.map(({ line }) => line).toSorted((a, b) => a.y - b.y)[Math.floor(found.length / 2)];
  const alone = samples.filter(({ ms }, index) => people.find(({ startMs, endMs }) => ms >= startMs && ms < endMs)?.faces.length === 1 && !hasGraphic(samples, index, lineAt, usual));
  const spokenMs = words.length > 0 ? words.at(-1)!.endMs - words[0]!.startMs : 0;
  return {
    measures: {
      durationMs,
      picture,
      shots: shots.length,
      shotLength: { shortest: round(Math.min(...lengths), 1), median: round(median(lengths), 1), longest: round(Math.max(...lengths), 1) },
      cutsPerMinute: round(((shots.length - 1) * 60_000) / durationMs, 1),
      speakerAlone: samples.length === 0 ? 0 : round(alone.length / samples.length, 2),
      wordsPerMinute: spokenMs < 1_000 ? null : round((words.length * 60_000) / spokenMs, 0),
      captions,
    },
    captionedMs: found.map(({ ms }) => ms),
  };
}

/* --------------------------------- Frames --------------------------------- */

export const MAX_REFERENCE_FRAMES = 40;
/** Shots leave some room for frames that show how captions change. */
const MOST_SHOTS = 28;
/** Closer frames show the same. */
const APART_MS = 700;

export interface ReferenceFrame {
  ms: number;
  /** Counted from 1. */
  shot: number;
  hasCaption: boolean;
}

/** Spreads a choice over a list that is in order. */
export function evenly<T>(all: readonly T[], most: number): T[] {
  if (all.length <= most) return [...all];
  return Array.from({ length: most }, (_, index) => all[Math.round((index * (all.length - 1)) / Math.max(1, most - 1))]!);
}

/** One frame for each shot, then frames with captions, then any others until there are enough. */
export function pickReferenceFrames(cutsMs: readonly number[], durationMs: number, captionedMs: readonly number[]): ReferenceFrame[] {
  const shots = shotsBetween(cutsMs, durationMs);
  const captioned = new Set(captionedMs);
  // In a shot with captions, one of their frames stands for the shot.
  const firsts = evenly(shots, MOST_SHOTS).map(({ startMs, endMs }) => {
    const middle = Math.floor((startMs + endMs) / 2);
    return captionedMs.filter((ms) => ms > startMs + 100 && ms < endMs - 100).toSorted((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0] ?? middle;
  });
  const chosen = [...firsts];
  const add = (candidates: readonly number[]) => {
    for (const ms of evenly(candidates, MAX_REFERENCE_FRAMES * 2)) {
      if (chosen.length >= MAX_REFERENCE_FRAMES) return;
      if (chosen.every((other) => Math.abs(other - ms) >= APART_MS)) chosen.push(ms);
    }
  };
  const room = MAX_REFERENCE_FRAMES - chosen.length;
  add(evenly(captionedMs, Math.max(1, room)));
  add(Array.from({ length: MAX_REFERENCE_FRAMES - 1 }, (_, index) => Math.floor(((index + 1) * durationMs) / MAX_REFERENCE_FRAMES)));
  return chosen.toSorted((a, b) => a - b).map((ms) => ({ ms, shot: shots.findIndex(({ endMs }) => ms < endMs) + 1, hasCaption: captioned.has(ms) }));
}

/* --------------------------------- Guide ---------------------------------- */

/** The rules and examples go to the AI with every plan, so they stay short. */
export const MAX_GUIDE_LENGTH = 6_000;

const seconds = (value: number) => `${value} s`;
/** The measured numbers as a part of the guide. */
export function describeMeasures({ shotLength, cutsPerMinute, speakerAlone, captions }: ReferenceMeasures): string[] {
  return [
    `- Shots last ${seconds(shotLength.median)} in the middle, ${seconds(shotLength.shortest)} at least and ${seconds(shotLength.longest)} at most. That is ${cutsPerMinute} cuts in a minute.`,
    `- The speaker is alone in the picture for ${Math.round(speakerAlone * 100)}% of the time.`,
    ...(captions ? [`- Captions have ${captions.wordsPerLine} words in a line, ${captions.mostWordsPerLine} at most, and their middle is ${captions.center}% from the top.`] : []),
  ];
}

/** What the AI reads about a style: STYLE.md with the measured numbers and the beats. */
export function styleGuide(rules: string, beats: readonly StyleBeat[], measures: ReferenceMeasures | null = null): { guide: string; problems: string[] } {
  const problems: string[] = [];
  if (rules === "") problems.push("STYLE.md is missing or empty");
  else if (!/^## Never$/m.test(rules)) problems.push('STYLE.md needs a part "## Never"');
  const examples = beats.map(({ reference, from, to, said, shown }) => `- ${reference}, ${from} to ${to} s. Said: ${said}. Shown: ${shown}.`);
  const guide = [
    rules,
    ...(measures ? ["## Measured in the reference", ...describeMeasures(measures)] : []),
    ...(examples.length > 0 ? ["## What the references do", ...examples] : []),
  ].join("\n");
  if (guide.length > MAX_GUIDE_LENGTH) problems.push(`STYLE.md and beats.json have ${guide.length} letters together, and ${MAX_GUIDE_LENGTH} at most`);
  return { guide, problems };
}

/** The measured numbers that a style can hold itself. They count more than what a model saw. */
export function withMeasures(style: Style, { captions, picture }: ReferenceMeasures): Style {
  if (!captions) return style;
  const format = picture.width > picture.height ? "horizontal" : "vertical";
  const own = style.captions[format];
  return {
    ...style,
    captions: {
      ...style.captions,
      [format]: {
        ...own,
        positionY: Math.min(85, Math.max(15, Math.round(captions.center))),
        wordsPerLine: Math.min(5, Math.max(1, Math.round(captions.wordsPerLine))),
      },
    },
  };
}
