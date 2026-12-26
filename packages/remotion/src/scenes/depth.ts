import { type CutoutPart, type EdlV1, mapOutputFrameToSourceFrame, buildSchedule, placeWords } from "@reelchemy/edl";
import { random } from "remotion";
import { canWriteNarrow } from "../fonts.ts";
import { textWidth } from "../measure.ts";
import type { Theme } from "../theme.ts";
import { planFilm, type Reel } from "./film.ts";
import { type Box, MOVE_FRAMES, type Shot, type Shots, type Stage } from "./stage.ts";

/** Videos that are white where people are. */
export type Cutouts = readonly { url: string; parts: readonly CutoutPart[] }[];

export interface GiantWord {
  text: string;
  startFrame: number;
}
/** Where a line of giant words is, before it is moved. */
export interface GiantPlace {
  size: number;
  /** Of the letters, from the top of the picture. */
  baseline: number;
  isNarrow: boolean;
}
export interface Depth {
  shot: Shot;
  words: GiantWord[];
  place: GiantPlace;
  /** From the hair to the chin, over the whole scene. */
  heads: Box[];
  url: string;
  /** Parts of the outline video. */
  reels: Reel[];
}

/** Height of a capital, and where the baseline is in a line as high as the font size. */
export const LETTERS = {
  narrow: { capital: 0.859, baseline: 0.924 },
  sans: { capital: 0.72, baseline: 0.883 },
} as const;
/** So much of the letters is hidden if they stand above the head. More, and they cannot be read. */
const HIDDEN = { plain: 0.4, outlined: 0.5 };
/** Above the letters, in parts of the height. */
const MARGIN = { vertical: 0.045, horizontal: 0.06 };
/** Capitals in parts of the height of the picture. Smaller ones are not giant. */
const [LEAST, MOST] = [0.062, { vertical: 0.22, horizontal: 0.36 }];
/** The heads, in parts of the line, if the letters stand at their height. */
const MOST_COVERED = { plain: 0.24, outlined: 0.42 };
/** Above the head they are easier to read. So the other place must make them this much larger. */
const WORTH_IT = 1.7;

/**
 * Above the heads and partly behind them, or at the height of the heads if
 * there is no room and enough letters can be seen on both sides.
 *
 * @param heads from the hair to the chin
 * @returns null if too little of it could be read
 */
export function placeGiant(text: string, heads: readonly Box[], { format, width, height, theme }: Stage): GiantPlace | null {
  const isNarrow = theme.giant.letters === "narrow" && canWriteNarrow(text);
  const { capital: share } = LETTERS[isNarrow ? "narrow" : "sans"];
  const length = textWidth(isNarrow || isGiantUpper(theme) ? text.toUpperCase() : text, isNarrow ? "narrow" : "sans");
  const hair = Math.min(...heads.map(({ y }) => y));
  const largest = Math.min(((width * 0.89) / length) * share, MOST[format] * height);
  const kind = theme.giant.outline ? "outlined" : "plain";
  const top = MARGIN[format] * height;
  const above = Math.min((hair - top) / (1 - HIDDEN[kind]), largest);
  const place = (capital: number, baseline: number) => ({ size: capital / share, baseline, isNarrow });
  const covered = heads.reduce((sum, head) => sum + head.width, 0) / ((largest / share) * length);
  const canBeside = largest >= LEAST * height && covered <= MOST_COVERED[kind];
  if (canBeside && largest > above * WORTH_IT) return place(largest, Math.max(top, hair - 0.1 * largest) + largest);
  return above >= LEAST * height ? place(above, hair + HIDDEN[kind] * above) : null;
}

export interface DepthPlan {
  scenes: Depth[];
  /** The scenes whose words are behind the speaker. */
  behind: ReadonlySet<string>;
}
const NO_CUTOUTS: Cutouts = [];
const planned = new WeakMap<EdlV1, { cutouts: Cutouts; plan: DepthPlan }>();
/** Worked out once for each edit and its outlines, because every frame asks. */
export function getDepth(edl: EdlV1, shots: Shots, cutouts: Cutouts = NO_CUTOUTS): DepthPlan {
  const known = planned.get(edl);
  if (known?.cutouts === cutouts) return known.plan;
  const plan = planDepth(edl, shots, cutouts);
  planned.set(edl, { cutouts, plan });
  return plan;
}

/** Which scenes can have their words behind the speaker, and all that is needed to draw them. */
export function planDepth(edl: EdlV1, shots: Shots, cutouts: Cutouts): DepthPlan {
  const giants = shots.filter(({ scene }) => scene?.elements[0]?.kind === "giant");
  if (giants.length === 0 || cutouts.length === 0) return { scenes: [], behind: new Set() };
  const film = planFilm(edl, shots);
  const schedule = buildSchedule(edl.keepSegments);
  const starts = new Map(placeWords(edl).map(({ word, startFrame }) => [word.id, { text: word.text, startFrame }]));
  const scenes = giants.flatMap((shot): Depth[] => {
    const element = shot.scene!.elements[0]!;
    if (element.kind !== "giant") return [];
    const words = element.wordIds.flatMap((id) => starts.get(id) ?? []);
    // The window arrives during the first frames.
    const first = Math.min(shot.endFrame - 1, shot.startFrame + (shot.startFrame === 0 ? 0 : MOVE_FRAMES));
    for (const { url, parts } of cutouts) {
      const found = findParts(shot, parts, (frame) => mapOutputFrameToSourceFrame(schedule, frame));
      if (!found) continue;
      const heads: Box[] = [];
      for (let frame = first; frame < shot.endFrame; frame += 5) {
        const place = film.placeAt(frame);
        if (!place) return [];
        heads.push(...found.partAt(frame).heads.map(place).filter(({ x, width }) => x + width > 0 && x < shots.stage.width));
      }
      const { theme } = shots.stage;
      const stage = theme.giant.tracking && random(shot.scene!.id) < 0.5
        ? { ...shots.stage, theme: { ...theme, giant: { ...theme.giant, letters: "sans" as const } } }
        : shots.stage;
      const place = heads.length > 0 ? placeGiant(writeGiant(words), joinHeads(heads), stage) : null;
      return place ? [{ shot, words, place, heads: joinHeads(heads), url, reels: found.reels }] : [];
    }
    return [];
  });
  return { scenes, behind: new Set(scenes.map(({ shot }) => shot.scene!.id)) };
}

/** Whether the sans is set in capitals. The narrow letters always are. */
export const isGiantUpper = ({ captions }: Theme) => captions.focus.uppercase;

/** Without the mark at its end, unless that is a question or a cry. */
export const writeGiant = (words: readonly { text: string }[]) => words.map(({ text }) => text).join(" ").replace(/(?<=.)[.,;:…]+$/u, "");

const join = (a: Box, b: Box): Box => {
  const [x, y] = [Math.min(a.x, b.x), Math.min(a.y, b.y)];
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
};
/** Heads that lie over each other hide the letters only once. */
function joinHeads(heads: readonly Box[]): Box[] {
  const joined: Box[] = [];
  for (const head of [...heads].sort((a, b) => a.x - b.x)) {
    const last = joined.at(-1);
    if (last && head.x <= last.x + last.width) joined[joined.length - 1] = join(last, head);
    else joined.push(head);
  }
  return joined;
}

/** Null if a frame of the scene has no good outline. */
function findParts({ startFrame, endFrame }: Shot, parts: readonly CutoutPart[], sourceOf: (frame: number) => number | null): { reels: Reel[]; partAt: (frame: number) => CutoutPart } | null {
  const reels: Reel[] = [];
  const found: CutoutPart[] = [];
  for (let frame = startFrame; frame < endFrame; frame += 1) {
    const source = sourceOf(frame);
    const part = source === null ? undefined : parts.find((one) => one.isGood && source >= one.startFrame && source < one.endFrame);
    if (!part || source === null) return null;
    found.push(part);
    const at = part.offset + source - part.startFrame;
    const last = reels.at(-1);
    if (last && at === last.sourceStartFrame + last.length) last.length += 1;
    else reels.push({ sourceStartFrame: at, outputStartFrame: frame, length: 1 });
  }
  return { reels, partAt: (frame) => found[frame - startFrame]! };
}
