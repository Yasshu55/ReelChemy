import type { SceneElement } from "@reelchemy/edl";
import { Stroke } from "./Drawn.tsx";
import { at, type ElementProps, LETTERS, newestOf, type RowProps, WAITING } from "./element.ts";
import { ICON_PATHS } from "./icons.ts";
import { arrive, type Box } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

const GAP = 30;
/** Between a drawing and its words. */
const SPACE = 20;

/** In a row if each has enough width, otherwise in two rows. */
export function placeIcons(count: number, box: Box): Box[] {
  const across = box.width / count >= 250 && (count < 4 || box.width > box.height * 1.5) ? count : Math.ceil(count / 2);
  const down = Math.ceil(count / across);
  const width = (box.width - GAP * (across - 1)) / across;
  const height = (box.height - GAP * (down - 1)) / down;
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / across);
    // A last row that is not full stands in the middle.
    const inRow = Math.min(across, count - row * across);
    const left = box.x + (box.width - inRow * width - (inRow - 1) * GAP) / 2;
    return { x: left + (index % across) * (width + GAP), y: box.y + row * (height + GAP), width, height };
  });
}

/** Things that are named, each as a small drawing with its words. */
export function Icons({ element, rows, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & RowProps & {
  element: Extract<SceneElement, { kind: "icons" }>;
}) {
  const places = placeIcons(rows.length, box);
  const [{ width, height }] = places as [Box];
  const texts = rows.map((row) => writeLine(row).split(" "));
  const size = Math.min(...texts.map((words) => fitWords(words, { size: 60, width, height: height * 0.36, lines: 3 }).size));
  // All labels take the height of the longest, so that the drawings stand on one line.
  const labelHeight = Math.max(...texts.map((words) => fitWords(words, { size, width, height: Infinity, lines: 9 }).lines.length)) * size * LINE_HEIGHT;
  const circle = Math.min(width * 0.72, height - labelHeight - SPACE, 300);
  const newest = isReturning ? -1 : newestOf(partFrames, frame);
  return places.map((place, index) => {
    const shown = isReturning ? 1 : arrive(frame, partFrames[index]!, 8, endFrame);
    const drawn = isReturning ? 1 : arrive(frame, partFrames[index]! + 2, 16, endFrame);
    const isNewest = index === newest;
    const { lines } = fitWords(texts[index]!, { size, width, height: Infinity, lines: 9 });
    return (
      <div key={index} style={{ ...at(place), display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: SPACE }}>
        <div style={{ flex: "none", width: circle, height: circle, borderRadius: circle, backgroundColor: isNewest ? accent : shown > 0 ? `${accent}26` : theme.colors.line, opacity: shown > 0 ? 1 : WAITING, transform: `scale(${0.9 + 0.1 * shown})` }}>
          <svg aria-hidden viewBox="0 0 24 24" width={circle * 0.56} height={circle * 0.56} style={{ display: "block", margin: circle * 0.22 }}>
            <Stroke path={ICON_PATHS[element.rows[index]!.icon]} drawn={drawn} color={isNewest ? "#FFFFFF" : accent} width={1.9} />
          </svg>
        </div>
        <div dir="auto" style={{ ...LETTERS, flex: "none", height: labelHeight, textAlign: "center", fontSize: size, lineHeight: LINE_HEIGHT, color: theme.colors.ink, opacity: shown }}>
          {lines.map((indexes) => (
            <div key={indexes[0]}>{indexes.map((one) => texts[index]![one]).join(" ")}</div>
          ))}
        </div>
      </div>
    );
  });
}
