import type { Style, WordToken } from "@reelchemy/edl";
import { type Face, faceOf, textWidth } from "./measure.ts";

export type TypeWord = Pick<WordToken, "text" | "emphasis" | "lettering">;

/** Headline type is large. Handwriting has small letters, so it needs more. */
const FACE_SIZE: Record<Face, number> = { sans: 1.25, script: 1.9 };
const HOOK_SIZE = 1.25;
/** Height of a line, in units of its own font size. */
const LEADING: Record<Face, number> = { sans: 1.12, script: 0.82 };
/** Indian scripts reach further above and below the line than Latin. */
const TALL_LEADING = 1.4;
const TALL = /[^\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u;

/** The size of a word next to a plain one, without that of the hook. */
export const faceSize = (word: TypeWord) => FACE_SIZE[faceOf(word)];
export const hookSize = (word: TypeWord) => (word.emphasis === "hook" ? HOOK_SIZE : 1);
/** How a style sets the words that matter. */
export type FocusLook = Style["captions"]["focus"];
/** The size of a word that matters, next to a plain one in the same face. */
export const stressSize = (word: TypeWord, focus?: FocusLook) =>
  Math.max(hookSize(word), focus && isFocus(word) && !isWritten(word) ? focus.scale : 1);
export const leadingOf = (word: TypeWord) =>
  TALL.test(word.text) ? TALL_LEADING : LEADING[faceOf(word)];

export const isFocus = (word: TypeWord) => word.emphasis !== "none";
const isWritten = (word: TypeWord) => faceOf(word) === "script";
/** Neighbors that look alike belong together and stay on one line. */
export const isSameRun = (a: TypeWord, b: TypeWord) =>
  (isFocus(a) && isFocus(b)) || (isWritten(a) && isWritten(b));

export interface Lines {
  /** The word that starts the second line, or null for one line. */
  secondLineAt: number | null;
  /** Below 1 if the words are too large for the space. */
  scale: number;
}

export interface Space {
  fontSize: number;
  width: number;
  height: number;
  uppercase: boolean;
  /** Without it, a word that matters is only larger if it is the hook. */
  focus?: FocusLook;
}

/** Whether a word is written in capitals. They would tear handwriting apart. */
export const isUpper = (word: TypeWord, { uppercase, focus }: Pick<Space, "uppercase" | "focus">) =>
  !isWritten(word) && (uppercase || (focus?.uppercase === true && isFocus(word)));

/** Width and height of one line in pixels. */
function measureLine(words: readonly TypeWord[], space: Space) {
  const { fontSize } = space;
  let width = 0;
  let height = 0;
  words.forEach((word, index) => {
    const size = fontSize * stressSize(word, space.focus) * faceSize(word);
    width += textWidth(isUpper(word, space) ? word.text.toUpperCase() : word.text, faceOf(word)) * size;
    // A space of the plain text between two words.
    if (index > 0) width += textWidth(" ", "sans") * fontSize;
    height = Math.max(height, leadingOf(word) * size);
  });
  return { width, height };
}

/**
 * Sets words in one or two lines, before any of them is shown. Two lines when
 * one would be long, or when the lettering changes. `isTied` says that a word
 * must not be parted from the one before it.
 */
export function planLines(
  words: readonly TypeWord[],
  space: Space,
  isTied: (index: number) => boolean = () => false,
): Lines {
  const fit = (lines: readonly (readonly TypeWord[])[]) => {
    const sizes = lines.map((line) => measureLine(line, space));
    const widest = Math.max(...sizes.map(({ width }) => width));
    const height = sizes.reduce((sum, size) => sum + size.height, 0);
    return { widest, scale: Math.min(1, space.width / widest, space.height / height) };
  };
  const single = fit([words]);
  let best: Lines = { secondLineAt: null, scale: single.scale };
  let bestCost = single.widest <= space.width * 0.62 ? 0.5 : 1 + 2 * (1 - single.scale);
  for (let at = 1; at < words.length; at += 1) {
    const { widest, scale } = fit([words.slice(0, at), words.slice(at)]);
    const [before, after] = [words[at - 1]!, words[at]!];
    const changesFace = isWritten(before) !== isWritten(after);
    const parts = isTied(at) || isSameRun(before, after);
    const cost =
      widest / Math.max(single.widest, 1) + 2 * (1 - scale) - (changesFace ? 0.6 : 0) + (parts ? 1.2 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = { secondLineAt: at, scale };
    }
  }
  return best;
}

/** Whether and how far to underline from its last word: a written run that ends the text. */
export function underlineWidth(words: readonly TypeWord[], { secondLineAt }: Lines): number | null {
  const last = words.at(-1);
  if (!last || !isWritten(last)) return null;
  let width = 0;
  for (let i = words.length - 1; i >= (secondLineAt ?? 0) && isWritten(words[i]!); i -= 1) {
    // In units of the last word, so a smaller neighbor counts for less.
    const size = hookSize(words[i]!) / hookSize(last);
    width += textWidth(words[i]!.text, "script") * size + (width > 0 ? 0.13 : 0);
  }
  return width;
}
