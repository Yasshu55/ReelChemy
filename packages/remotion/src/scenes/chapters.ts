import type { CHAPTER_UNITS, EdlV1, SceneElement } from "@reelchemy/edl";
import type { Shot } from "./stage.ts";

type Unit = (typeof CHAPTER_UNITS)[number];
type ChapterElement = Extract<SceneElement, { kind: "chapter" }>;
export interface Chapter {
  shot: Shot;
  wordIds: string[];
  unit: Unit | null;
  /** Within its unit, from 1. Null if nothing is counted. */
  number: number | null;
  /** How many there are of its unit. */
  count: number;
}

const ORDINALS = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth"];
const CARDINALS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** The number that the speaker gives a part, as in "the third one", "step three" or "number 3". */
function saidNumber(words: readonly string[], unit: Unit): number | null {
  const said = words.map(plain);
  for (const [index, word] of said.entries()) {
    const ordinal = ORDINALS.indexOf(word);
    if (ordinal >= 0) return ordinal + 1;
    const ranked = /^(\d{1,2})(st|nd|rd|th)$/.exec(word);
    if (ranked) return Number(ranked[1]);
    const before = said[index - 1];
    if (before !== unit && before !== "number") continue;
    const cardinal = CARDINALS.indexOf(word);
    if (cardinal >= 0) return cardinal + 1;
    if (/^\d{1,2}$/.test(word)) return Number(word);
  }
  return null;
}

/**
 * The chapters of the video in order. The app counts them, because a model
 * would get it wrong as soon as one is left out. What the speaker says goes first.
 */
export function chaptersIn(shots: readonly Shot[], words: EdlV1["words"]): Chapter[] {
  const latest = new Map<Unit, number>();
  const chapters = shots.flatMap((shot): Omit<Chapter, "count">[] => {
    const element = shot.scene?.elements.find((one): one is ChapterElement => one.kind === "chapter");
    if (!element || !shot.scene) return [];
    const { unit, wordIds } = element;
    if (unit === null) return [{ shot, wordIds, unit, number: null }];
    const { firstWordId, lastWordId } = shot.scene;
    const [from, to] = [firstWordId, lastWordId].map((id) => words.findIndex((word) => word.id === id)) as [number, number];
    const heard = words.slice(from, to + 1).filter(({ deleted }) => !deleted).map(({ text }) => text);
    const next = (latest.get(unit) ?? 0) + 1;
    const said = saidNumber(heard, unit);
    // A number that goes backwards belongs to something else.
    const number = said !== null && said >= next ? said : next;
    latest.set(unit, number);
    return [{ shot, wordIds, unit, number }];
  });
  return chapters.map((chapter) => ({ ...chapter, count: chapter.unit ? latest.get(chapter.unit)! : 1 }));
}

/** "Step 2", or nothing where nothing is counted. */
export const writeCount = ({ unit, number }: Pick<Chapter, "unit" | "number">) =>
  unit === null || number === null ? "" : `${unit.charAt(0).toUpperCase()}${unit.slice(1)} ${number}`;
