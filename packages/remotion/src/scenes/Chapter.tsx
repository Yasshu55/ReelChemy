import { paint } from "../theme.ts";
import { type Chapter as ChapterPlan, writeCount } from "./chapters.ts";
import { at, type ElementProps, LETTERS, type SaidWords } from "./element.ts";
import { arrive } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

const DOT = 26;
/** Between two dots. */
const STRIDE = 128;

/** The title of the part that begins, large, with its number and how far the video is. */
export function Chapter({ chapter, words, uppercase, box, frame, startFrame, endFrame, isReturning, accent, theme }: ElementProps & {
  chapter: ChapterPlan;
  words: SaidWords;
  uppercase: boolean;
}) {
  const { colors } = theme;
  const label = writeCount(chapter);
  const line = writeLine(words);
  const texts = (uppercase ? line.toUpperCase() : line).split(" ");
  const isWide = box.width > box.height * 1.3;
  const { size, lines } = fitWords(texts, { size: isWide ? 200 : 176, width: box.width, height: box.height * 0.6, lines: 3 });
  const labelSize = Math.min(64, size * 0.6);
  const shown = isReturning ? 1 : arrive(frame, startFrame, 8, endFrame);
  const { number, count } = chapter;
  const stride = Math.min(STRIDE, (box.width - DOT) / Math.max(1, count - 1));
  const way = (count - 1) * stride;
  // The line goes on to this part as it begins.
  const reached = number === null ? 0 : Math.max(0, number - 2 + (isReturning ? 1 : arrive(frame, startFrame + 4, 12, endFrame)));
  return (
    <div style={{ ...at(box), ...LETTERS, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center" }}>
      {label !== "" && (
        <div style={{ fontSize: labelSize, lineHeight: 1.3, color: colors.muted, opacity: shown }}>{uppercase ? label.toUpperCase() : label}</div>
      )}
      <div dir="auto" style={{ fontSize: size, lineHeight: LINE_HEIGHT, color: colors.ink }}>
        {lines.map((indexes) => (
          <div key={indexes[0]}>
            {indexes.map((index, position) => {
              const said = isReturning ? 1 : arrive(frame, words[index]?.startFrame ?? startFrame, 7, endFrame);
              return (
                <span key={index}>
                  {position > 0 && " "}
                  <span style={{ display: "inline-block", opacity: said, transform: `translateY(${(1 - said) * 0.18 * theme.motion.rise}em)`, ...(colors.shine ? paint(accent, theme) : {}) }}>{texts[index]}</span>
                </span>
              );
            })}
          </div>
        ))}
      </div>
      {number !== null && count > 1 && (
        <svg aria-hidden width={way + DOT * 2} height={DOT * 2} style={{ marginTop: size * 0.35, opacity: shown, overflow: "visible" }}>
          <path d={`M${DOT} ${DOT} H${DOT + way}`} stroke={colors.line} strokeWidth={5} />
          <path d={`M${DOT} ${DOT} H${DOT + Math.min(way, reached * stride)}`} stroke={accent} strokeWidth={5} />
          {Array.from({ length: count }, (_, index) => {
            const isPast = index + 1 < number || (index + 1 === number && reached >= number - 1.05);
            const isNow = index + 1 === number;
            return <circle key={index} cx={DOT + index * stride} cy={DOT} r={isNow ? DOT * 0.62 : DOT * 0.4} fill={isPast ? accent : colors.sheet} stroke={isPast ? accent : colors.line} strokeWidth={5} />;
          })}
        </svg>
      )}
    </div>
  );
}
