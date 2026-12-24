import {
  buildSchedule,
  type EdlV1,
  placeWord,
  type WordToken,
} from "@reelchemy/edl";

export interface CaptionWord extends Pick<WordToken, "id" | "text" | "emphasis" | "lettering"> {
  startFrame: number;
}

/** Words shown together. `endFrame` is exclusive. */
export interface CaptionPage {
  startFrame: number;
  endFrame: number;
  words: CaptionWord[];
}

/** How long a page stays after its last word if nothing replaces it. */
const HOLD_FRAMES = 15;

/** Groups the visible words. A page never crosses a cut. */
export function getCaptionPages(
  edl: Pick<EdlV1, "keepSegments" | "words" | "captionStyle">,
): CaptionPage[] {
  const schedule = buildSchedule(edl.keepSegments);
  const pages: (CaptionPage & { rangeIndex: number })[] = [];
  for (const word of edl.words) {
    const placed = placeWord(schedule, word);
    if (!placed) continue;
    const { id, text, emphasis, lettering } = word;
    const { rangeIndex, startFrame, endFrame } = placed;
    const drawn = { id, text, emphasis, ...(lettering ? { lettering } : {}), startFrame };
    const page = pages.at(-1);
    if (
      page?.rangeIndex === rangeIndex &&
      page.words.length < edl.captionStyle.wordsPerLine
    ) {
      page.words.push(drawn);
      page.endFrame = endFrame;
    } else {
      pages.push({
        rangeIndex,
        startFrame,
        endFrame,
        words: [drawn],
      });
    }
  }
  return pages.map(({ rangeIndex, startFrame, endFrame, words }, index) => {
    const range = schedule.ranges[rangeIndex]!;
    const cutFrame =
      range.outputStartFrame + range.sourceEndFrame - range.sourceStartFrame;
    const nextFrame = pages[index + 1]?.startFrame ?? Infinity;
    return {
      startFrame,
      endFrame: Math.min(endFrame + HOLD_FRAMES, nextFrame, cutFrame),
      words,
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
}
