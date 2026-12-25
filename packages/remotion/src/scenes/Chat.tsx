import type { SceneElement } from "@reelchemy/edl";
import { at, type ElementProps, LETTERS, type RowProps } from "./element.ts";
import { arrive, type Box } from "./stage.ts";
import { type Fitted, fitWords, LINE_HEIGHT } from "./words.ts";

const GAP = 26;
const INSET = 34;

/** One size for all, so that everything fits. */
export function planChat(texts: readonly (readonly string[])[], box: Box): { size: number; bubbles: Fitted[] } {
  const width = box.width * 0.8 - 2 * INSET;
  for (let size = 88; ; size *= 0.95) {
    const bubbles = texts.map((words) => fitWords(words, { size, width, height: Infinity, lines: 9 }));
    const total = bubbles.reduce((sum, { lines }) => sum + lines.length * size * LINE_HEIGHT + INSET * 1.3, 0) + GAP * (texts.length - 1);
    if ((total <= box.height && bubbles.every((one) => one.size === size)) || size < 18) return { size, bubbles };
  }
}

/** A message starts with a capital and never ends in the comma of a longer sentence. */
export const asMessage = (words: readonly string[]) =>
  words.map((word, index) => {
    const text = index === words.length - 1 ? word.replace(/(?<=.)[,;:]+$/u, "") : word;
    return index === 0 ? text.charAt(0).toLocaleUpperCase("en") + text.slice(1) : text;
  });

/** What people say to each other. Each word is typed as it is heard. */
export function Chat({ element, rows, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & RowProps & {
  element: Extract<SceneElement, { kind: "chat" }>;
}) {
  const { colors, graphics } = theme;
  const texts = rows.map((row) => asMessage(row.map(({ text }) => text)));
  const { size, bubbles } = planChat(texts, box);
  return (
    <div style={{ ...at(box), display: "flex", flexDirection: "column", justifyContent: "center", gap: GAP }}>
      {rows.map((words, index) => {
        const isRight = element.rows[index]!.side === "right";
        const shown = isReturning ? 1 : arrive(frame, partFrames[index]!, 7, endFrame);
        const corner = isRight ? { borderBottomRightRadius: 8 } : { borderBottomLeftRadius: 8 };
        return (
          <div
            key={index}
            dir="auto"
            style={{
              ...LETTERS,
              alignSelf: isRight ? "flex-end" : "flex-start",
              padding: `${INSET * 0.6}px ${INSET}px ${INSET * 0.7}px`,
              borderRadius: 34,
              ...corner,
              backgroundColor: isRight ? accent : graphics.panel ? colors.paper : colors.sheet,
              boxShadow: isRight || graphics.panel ? "none" : `inset 0 0 0 3px ${colors.line}`,
              color: isRight ? "#FFFFFF" : colors.ink,
              fontSize: size,
              lineHeight: LINE_HEIGHT,
              opacity: shown,
              transform: `translateY(${(1 - shown) * 30 * theme.motion.rise}px)`,
            }}
          >
            {bubbles[index]!.lines.map((line) => (
              <div key={line[0]}>
                {line.map((one, position) => (
                  <span key={one} style={{ opacity: isReturning || frame >= words[one]!.startFrame ? 1 : 0 }}>
                    {position > 0 && " "}
                    {texts[index]![one]}
                  </span>
                ))}
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}
