import { extractFacts } from "./facts.ts";
import type { WordToken } from "./schema.ts";

/*
 * Chooses the words that a new project emphasizes, without a model
 * (SPEC.md §4). By what they say, not by where they stand.
 */

const FUNCTION_WORDS = new Set(
  ("a about after again all also am an and another any are aren't as at be because been before being both but by " +
    "can can't cannot could couldn't did didn't do does doesn't doing don't done each either else even ever every for " +
    "from get gets getting got had hadn't has hasn't have haven't having he he'd he'll he's her here here's hers him " +
    "his how i i'd i'll i'm i've if in into is isn't it it'd it'll it's its itself just let let's like may me might " +
    "mine more most much must my myself neither no nor not now of off oh ok okay on once one only onto or other our " +
    "ours out over own per quite rather really same shall she she'd she'll she's should shouldn't since so some such " +
    "than that that'll that's the their theirs them themselves then there there's these they they'd they'll they're " +
    "they've this those though through to too under until up upon us very was wasn't we we'd we'll we're we've well " +
    "were weren't what what's when where which while who who's whom whose why will with within without won't would " +
    "wouldn't yes yet you you'd you'll you're you've your yours yourself").split(" "),
);
/** English speech has about 45 % function words, its neighbors under 20 %. */
const MIN_ENGLISH_SHARE = 0.25;

const plain = (text: string) =>
  text.toLowerCase().replaceAll("’", "'").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, "");
const lengthOf = (text: string) => text.match(/\p{L}/gu)?.length ?? 0;
/** Whether a word closes a sentence. The dot of "Rs." does not. */
export const endsSentence = (text: string) => /[.!?…।॥。！？؟]["'”’)\]]*$/.test(text) && !/^rs\.$/i.test(text);

export function chooseEmphasis(
  words: readonly Pick<WordToken, "id" | "text" | "deleted">[],
): Map<string, "accent" | "hook"> {
  const visible = words.filter((word) => !word.deleted);
  const known = visible.filter(({ text }) => FUNCTION_WORDS.has(plain(text)));
  const isEnglish = known.length > 0 && known.length / visible.length >= MIN_ENGLISH_SHARE;
  const figures = extractFacts(visible);
  const chosen = new Map<string, "accent" | "hook">();

  const sentences: (typeof visible)[] = [[]];
  for (const word of visible) {
    sentences.at(-1)?.push(word);
    if (endsSentence(word.text)) sentences.push([]);
  }
  for (const sentence of sentences) {
    const ids = new Set(sentence.map(({ id }) => id));
    const figure = figures.findLast(
      ({ unit, wordIds }) => (unit !== null || !isEnglish) && wordIds.every((id) => ids.has(id)),
    );
    let focus = figure?.wordIds ?? [];
    if (!figure && isEnglish) {
      let longest = 0;
      for (const { id, text } of sentence) {
        const length = lengthOf(text);
        if (length === 0 || length < longest || FUNCTION_WORDS.has(plain(text))) continue;
        longest = length;
        focus = [id];
      }
    }
    const level = isEnglish && chosen.size === 0 ? "hook" : "accent";
    for (const id of focus) chosen.set(id, level);
  }

  const first = visible[0];
  if (first && (!isEnglish || chosen.size === 0)) chosen.set(first.id, "hook");
  return chosen;
}
