import { buildSchedule, type PlacedWord, placeWords, type WordToken } from "@reelchemy/edl";
import { getShots, layoutMoves } from "../scenes/stage.ts";
import { speakerSpace } from "./placement.ts";
import { findTies, groupPhrases, type PhraseEdl } from "./phrases.ts";
import type { Surface } from "../theme.ts";

export interface CaptionWord extends Pick<WordToken, "id" | "text" | "emphasis" | "lettering"> {
  startFrame: number;
}

/** Words shown together. `endFrame` is exclusive. */
export interface CaptionPage {
  startFrame: number;
  endFrame: number;
  words: CaptionWord[];
  /** Signature only: whether each word must stay with the one before it. */
  tied?: boolean[];
}

/** How long a page stays after its last word if nothing replaces it. */
const HOLD_FRAMES = 15;

/** Words by count. A page never crosses a cut. */
function groupByCount(edl: PhraseEdl): PlacedWord[][] {
  const groups: PlacedWord[][] = [];
  for (const placed of placeWords(edl)) {
    const group = groups.at(-1);
    if (group?.[0]?.rangeIndex === placed.rangeIndex && group.length < edl.captionStyle.wordsPerLine) {
      group.push(placed);
    } else {
      groups.push([placed]);
    }
  }
  return groups;
}

/** Groups the visible words. Signature groups by phrase, the others by count. */
export function getCaptionPages(edl: PhraseEdl): CaptionPage[] {
  const { ranges } = buildSchedule(edl.keepSegments);
  const isSignature = edl.captionStyle.preset === "signature";
  const groups = isSignature ? groupPhrases(edl, speakerSpace(edl.captionStyle)) : groupByCount(edl);
  // Gone before the picture moves over it.
  const moves = isSignature ? layoutMoves(getShots(edl)) : [];
  return groups.map((group, index) => {
    const [first, last] = [group[0]!, group.at(-1)!];
    const range = ranges[first.rangeIndex]!;
    const cutFrame = range.outputStartFrame + range.sourceEndFrame - range.sourceStartFrame;
    const nextFrame = groups[index + 1]?.[0]?.startFrame ?? Infinity;
    const moveFrame = moves.find((frame) => frame >= last.endFrame) ?? Infinity;
    return {
      startFrame: first.startFrame,
      endFrame: Math.min(last.endFrame + HOLD_FRAMES, nextFrame, cutFrame, moveFrame),
      words: group.map(({ word: { id, text, emphasis, lettering }, startFrame }) => ({
        id,
        text,
        emphasis,
        ...(lettering ? { lettering } : {}),
        startFrame,
      })),
      ...(isSignature ? { tied: findTies(group) } : {}),
    };
  });
}

/** The page on screen, or undefined between pages. */
export function pageAt(pages: readonly CaptionPage[], frame: number) {
  return pages.find((page) => frame >= page.startFrame && frame < page.endFrame);
}

/** What each preset needs to draw one word. */
export interface CaptionWordProps {
  word: CaptionWord;
  /** The word being spoken, or the last one spoken before a short pause. */
  active: boolean;
  /** Frames since the word began. Negative before it. */
  age: number;
  textColor: string;
  highlightColor: string;
  /** What is behind the text. Footage if not given. */
  surface?: Surface;
  /** Signature: the length of the line under a written run, on its last word. */
  underline?: number | null;
}
