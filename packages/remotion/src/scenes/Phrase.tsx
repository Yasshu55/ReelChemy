import { fitWords, LINE_HEIGHT } from "./words.ts";
import { at, type ElementProps, LETTERS, type SaidWords } from "./element.ts";
import { paint } from "../theme.ts";
import { arrive } from "./stage.ts";

const SMALL = 68;
/** The words that matter are this much larger. */
const TIMES = 2.3;

/** Runs of large and of small words. Each run has lines of its own. */
function planPhrase(words: SaidWords, isBig: readonly boolean[], width: number, height: number) {
  const runs: { from: number; big: boolean; texts: string[] }[] = [];
  words.forEach(({ text }, index) => {
    const run = runs.at(-1);
    if (run && run.big === isBig[index]) run.texts.push(text);
    else runs.push({ from: index, big: isBig[index] ?? false, texts: [text] });
  });
  for (let small = SMALL; ; small *= 0.95) {
    const fitted = runs.map(({ from, big, texts }) => {
      const { size, lines } = fitWords(texts, { size: small * (big ? TIMES : 1), width, height: Infinity, lines: big ? 2 : 3 });
      return { big, size, lines: lines.map((line) => line.map((index) => from + index)) };
    });
    const total = fitted.reduce((sum, { size, lines }) => sum + size * LINE_HEIGHT * lines.length, 0);
    if (total <= height || small < 16) return fitted;
  }
}

/** One line of thought, set small and large. Every word comes as it is said. */
export function Phrase({ words, big, box, frame, endFrame, isReturning, accent, theme }: ElementProps & { words: SaidWords; big: ReadonlySet<number> }) {
  const { uppercase } = theme.captions.focus;
  const drawn = words.map((word, index) => (uppercase && big.has(index) ? { ...word, text: word.text.toUpperCase() } : word));
  const runs = planPhrase(drawn, words.map((_, index) => big.has(index)), box.width, box.height);
  return (
    <div dir="auto" style={{ ...at(box), ...LETTERS, display: "flex", flexDirection: "column", justifyContent: "center", textAlign: "center", lineHeight: LINE_HEIGHT }}>
      {runs.flatMap(({ big: isBig, size, lines }) =>
        lines.map((line) => (
          <div key={line[0]} style={{ fontSize: size, color: isBig ? accent : theme.colors.ink }}>
            {line.map((index, position) => {
              const shown = isReturning ? 1 : arrive(frame, words[index]!.startFrame, isBig ? 6 : 4, endFrame);
              return (
                <span key={index}>
                  {position > 0 && " "}
                  <span style={{ display: "inline-block", opacity: shown, transform: isBig ? `scale(${0.86 + 0.14 * shown})` : "none", ...(isBig ? paint(accent, theme) : {}) }}>{drawn[index]!.text}</span>
                </span>
              );
            })}
          </div>
        )),
      )}
    </div>
  );
}
