import { type EdlV1, endsSentence, extractFacts, type PlacedWord, placeWords, sceneStatus } from "@reelchemy/edl";
import { isFocus, isSameRun, planLines, type Space } from "../typeset.ts";

/*
 * Groups the words of Signature by what belongs together, not by count
 * (SPEC.md §7.6).
 */

/** A phrase never spans a pause this long, which protected gaps can leave. */
const PAUSE_FRAMES = 18;
/** Shorter than this, a phrase flashes by. */
const MIN_FRAMES = 12;
/** A focus can be longer than a phrase may be, but not without end. */
const MAX_TIED_WORDS = 6;

const endsClause = (text: string) => /[,;:،–—]["'”’)\]]*$/.test(text);
/** Point at the next word, so a phrase should not end with one. */
const LEADS_ON = new Set(
  "a an the my your his her its our their this that these those and or but to of in on at for from with by per is are was were i you he she we they it it's i'm not no very".split(" "),
);
const leadsOn = (text: string) => LEADS_ON.has(text.toLowerCase().replaceAll("’", "'"));

/** Whether each word is tied to the one before it. */
export function findTies(words: readonly PlacedWord[]): boolean[] {
  const factOf = new Map<string, string>();
  for (const { id, wordIds } of extractFacts(words.map(({ word }) => word))) {
    for (const wordId of wordIds) factOf.set(wordId, id);
  }
  return words.map(({ word }, index) => {
    const before = words[index - 1]?.word;
    if (!before) return false;
    const fact = factOf.get(word.id);
    return (fact !== undefined && fact === factOf.get(before.id)) || isSameRun(before, word);
  });
}

/** The words that a graphic writes as they are said, so that the caption would only repeat them. In scenes that hold. */
export function takeawayWords(edl: Pick<EdlV1, "keepSegments" | "words" | "scenes" | "facts">): Set<string> {
  const status = sceneStatus(edl);
  const shown = (edl.scenes ?? []).filter(({ id }) => status.get(id)?.active);
  const order = new Map(edl.words.map(({ id }, index) => [id, index]));
  return new Set(
    shown.flatMap(({ layout, elements, reveals }) =>
      elements.flatMap((one, element) => {
        // A takeaway beside the speaker comes after its words, but a phrase is written word by word.
        if (one.kind === "phrase" || one.kind === "giant" || one.kind === "chapter" || (one.kind === "takeaway" && layout === "speaker")) return one.wordIds;
        const phrases = one.kind === "chat" ? one.rows.map(({ wordIds }) => wordIds) : one.kind === "clip" && one.treatment === "full" && one.labelWordIds ? [one.labelWordIds] : [];
        // A message or a clip may come later than its words. Then they need their caption.
        return phrases.flatMap((wordIds, part) => {
          const reveal = reveals.find((other) => other.element === element && other.part === part);
          return reveal && order.get(reveal.wordId)! > order.get(wordIds[0]!)! ? [] : wordIds;
        });
      }),
    ),
  );
}

/** Splits where a phrase must end: cuts, sentences, scenes, takeaways and long pauses. */
function findThoughts(edl: Pick<EdlV1, "keepSegments" | "words" | "scenes" | "facts">): PlacedWord[][] {
  const edges = new Set<number>();
  for (const status of sceneStatus(edl).values()) {
    if (status.active) edges.add(status.startFrame).add(status.endFrame);
  }
  const large = takeawayWords(edl);
  const thoughts: PlacedWord[][] = [];
  let previous: PlacedWord | undefined;
  for (const placed of placeWords(edl)) {
    const continues =
      previous !== undefined &&
      previous.rangeIndex === placed.rangeIndex &&
      !endsSentence(previous.word.text) &&
      !edges.has(placed.startFrame) &&
      large.has(previous.word.id) === large.has(placed.word.id) &&
      placed.startFrame - previous.endFrame < PAUSE_FRAMES;
    if (continues) thoughts.at(-1)?.push(placed);
    else thoughts.push([placed]);
    previous = placed;
  }
  return thoughts;
}

export type PhraseEdl = Pick<EdlV1, "meta" | "keepSegments" | "words" | "captionStyle" | "scenes" | "facts" | "style">;

/** The words of every caption, in order. */
export function groupPhrases(edl: PhraseEdl, space: Space): PlacedWord[][] {
  const most = edl.captionStyle.wordsPerLine;
  return findThoughts(edl).flatMap((thought) => {
    const tied = findTies(thought);

    /** How bad it would be to show words `from` to `to` as one phrase. */
    const costOf = (from: number, to: number): number => {
      const words = thought.slice(from, to);
      const inner = tied.slice(from + 1, to);
      const isWhole = inner.length > 0 && inner.every(Boolean) && words.length <= MAX_TIED_WORDS;
      if (words.length > most && !isWhole) return Infinity;
      let cost = 2;
      if (words.length === 1 && thought.length > 1) cost += 4;
      const last = words.at(-1)!;
      if (to < thought.length) {
        if (tied[to]) cost += 1_000;
        if (!endsClause(last.word.text)) cost += 1;
        if (leadsOn(last.word.text)) cost += 1.5;
      }
      cost += 2 * words.slice(0, -1).filter(({ word }) => endsClause(word.text)).length;
      const runs = words.filter(({ word }, i) => isFocus(word) && !(i > 0 && isFocus(words[i - 1]!.word))).length;
      if (runs > 1) cost += 100 * (runs - 1);
      const until = thought[to]?.startFrame ?? last.endFrame;
      if (until - words[0]!.startFrame < MIN_FRAMES) cost += 3;
      const { scale } = planLines(words.map(({ word }) => word), space, (i) => tied[from + i] ?? false);
      return cost + 12 * (1 - scale);
    };

    // The cheapest way to divide the first n words, for every n.
    const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
    for (let to = 1; to <= thought.length; to += 1) {
      let choice = { cost: Infinity, from: to - 1 };
      for (let from = Math.max(0, to - Math.max(most, MAX_TIED_WORDS)); from < to; from += 1) {
        const cost = best[from]!.cost + costOf(from, to);
        if (cost < choice.cost) choice = { cost, from };
      }
      best.push(choice);
    }
    const phrases: PlacedWord[][] = [];
    for (let to = thought.length; to > 0; to = best[to]!.from) phrases.unshift(thought.slice(best[to]!.from, to));
    return phrases;
  });
}
