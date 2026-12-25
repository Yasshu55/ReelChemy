import type { SceneElement } from "@reelchemy/edl";
import { Stroke } from "./Drawn.tsx";
import { at, type ElementProps, LETTERS, newestOf, type RowProps, tile, WAITING } from "./element.ts";
import { arrive, type Box } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

type Form = Extract<SceneElement, { kind: "steps" }>["form"];
interface Point {
  x: number;
  y: number;
}
interface Plan {
  boxes: Box[];
  /** From each step to the next. A loop has one more, back to the first. */
  arrows: Point[][];
}

const GAP = 74;
/** Narrower than this, a long word would be too small to read. */
const LEAST_WIDTH = 230;
/** An arrow stays this far away from the steps. */
const CLEAR = 12;

const bend = (from: Point, over: Point, to: Point): Point[] =>
  Array.from({ length: 13 }, (_, index) => {
    const t = index / 12;
    const mix = (a: number, b: number, c: number) => (1 - t) ** 2 * a + 2 * t * (1 - t) * b + t ** 2 * c;
    return { x: mix(from.x, over.x, to.x), y: mix(from.y, over.y, to.y) };
  });
const straight = (from: Point, to: Point) => bend(from, { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }, to);
const middle = ({ x, y, width, height }: Box): Point => ({ x: x + width / 2, y: y + height / 2 });

/** Rows that turn at their end, so that every arrow is short. */
function planChain(count: number, box: Box): Plan {
  const isWide = box.width > box.height * 1.15;
  // Three narrow boxes would make the words small, so they go below each other unless there is much room.
  const across = count <= 3 ? (box.width - GAP * (count - 1) >= count * box.height * 0.6 && box.width / count >= 2 * LEAST_WIDTH ? count : 1) : isWide && box.width / count >= LEAST_WIDTH + GAP ? count : Math.ceil(count / 2);
  const down = Math.ceil(count / across);
  const width = (box.width - GAP * (across - 1)) / across;
  const height = Math.min((box.height - GAP * (down - 1)) / down, width * 1.1);
  const top = box.y + (box.height - down * height - (down - 1) * GAP) / 2;
  const boxes = Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / across);
    const column = row % 2 === 0 ? index % across : across - 1 - (index % across);
    return { x: box.x + column * (width + GAP), y: top + row * (height + GAP), width, height };
  });
  const arrows = boxes.slice(1).map((next, index) => {
    const [a, b] = [boxes[index]!, next];
    const [from, to] = [middle(a), middle(b)];
    if (a.y !== b.y) return straight({ x: from.x, y: a.y + a.height + CLEAR }, { x: to.x, y: b.y - CLEAR });
    const way = Math.sign(to.x - from.x);
    return straight({ x: from.x + way * (width / 2 + CLEAR), y: from.y }, { x: to.x - way * (width / 2 + CLEAR), y: to.y });
  });
  return { boxes, arrows };
}

/** Each step is higher than the one before. */
function planClimb(count: number, box: Box): Plan {
  const width = (box.width - 18 * (count - 1)) / count;
  const height = box.height * (count <= 3 ? 0.36 : 0.28);
  const rise = (box.height - height) / (count - 1);
  const boxes = Array.from({ length: count }, (_, index) => ({ x: box.x + index * (width + 18), y: box.y + box.height - height - index * rise, width, height }));
  const arrows = boxes.slice(1).map((b, index) => {
    const a = boxes[index]!;
    const from = { x: a.x + a.width * 0.5, y: a.y - CLEAR };
    const to = { x: b.x - CLEAR, y: b.y + b.height / 2 };
    return bend(from, { x: from.x, y: to.y }, to);
  });
  return { boxes, arrows };
}

/** Steps on a ring, with arrows along it. */
function planLoop(count: number, box: Box): Plan {
  const [width, height] = [box.width * (count > 4 ? 0.3 : 0.38), box.height * (count > 4 ? 0.24 : count > 2 ? 0.27 : 0.4)];
  const [rx, ry, center] = [(box.width - width) / 2, (box.height - height) / 2, middle(box)];
  const start = count === 2 ? -Math.PI : -Math.PI / 2;
  const angle = (index: number) => start + (index * 2 * Math.PI) / count;
  const on = (turn: number): Point => ({ x: center.x + rx * Math.cos(turn), y: center.y + ry * Math.sin(turn) });
  const boxes = Array.from({ length: count }, (_, index) => {
    const { x, y } = on(angle(index));
    return { x: x - width / 2, y: y - height / 2, width, height };
  });
  const isClear = ({ x, y }: Point) => boxes.every((one) => x < one.x - CLEAR || x > one.x + one.width + CLEAR || y < one.y - CLEAR || y > one.y + one.height + CLEAR);
  const arrows = boxes.map((_, index) => Array.from({ length: 41 }, (__, step) => on(angle(index) + ((step / 40) * 2 * Math.PI) / count)).filter(isClear));
  return { boxes, arrows };
}

export function planSteps(form: Form, count: number, box: Box): Plan {
  if (form === "loop") return planLoop(count, box);
  if (form === "climb" && box.width / count >= LEAST_WIDTH) return planClimb(count, box);
  return planChain(count, box);
}

/** Things that lead to each other. An arrow goes to each one as it is said. */
export function Steps({ element, rows, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & RowProps & {
  element: Extract<SceneElement, { kind: "steps" }>;
}) {
  const { colors, graphics } = theme;
  const { boxes, arrows } = planSteps(element.form, rows.length, box);
  const texts = rows.map((row) => writeLine(row).split(" "));
  const [{ width, height }] = boxes as [Box];
  const inner = { width: width - 40, height: height - 36 };
  const size = Math.min(...texts.map((words) => fitWords(words, { size: 72, ...inner, lines: 4 }).size));
  const newest = isReturning ? -1 : newestOf(partFrames, frame);
  const lineWidth = graphics.marks === "drawn" ? 10 : 7;
  return (
    <>
      {boxes.map((place, index) => {
        const shown = isReturning ? 1 : arrive(frame, partFrames[index]!, 8, endFrame);
        const { lines } = fitWords(texts[index]!, { size, width: inner.width, height: Infinity, lines: 9 });
        return (
          <div
            key={index}
            style={{
              ...at(place),
              ...tile(theme, index === newest ? accent : undefined),
              opacity: WAITING + (1 - WAITING) * shown,
              transform: `scale(${0.95 + 0.05 * shown})`,
            }}
          >
            <div dir="auto" style={{ ...LETTERS, position: "absolute", inset: 0, display: "flex", flexDirection: "column", justifyContent: "center", textAlign: "center", fontSize: size, lineHeight: LINE_HEIGHT, color: colors.ink, opacity: shown }}>
              {lines.map((indexes) => (
                <div key={indexes[0]}>{indexes.map((one) => texts[index]![one]).join(" ")}</div>
              ))}
            </div>
          </div>
        );
      })}
      <svg aria-hidden style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }} width={1} height={1}>
        {arrows.map((points, index) => {
          const last = points.at(-1);
          const before = points.at(-4) ?? points[0];
          if (!last || !before || points.length < 3) return null;
          // The one that closes a loop comes after its last step.
          const from = index + 1 < rows.length ? partFrames[index + 1]! - 5 : partFrames.at(-1)! + 9;
          const drawn = isReturning ? 1 : arrive(frame, from, 9, endFrame);
          const turn = Math.atan2(last.y - before.y, last.x - before.x);
          const tip = (side: number) => `${last.x - 26 * Math.cos(turn + side)} ${last.y - 26 * Math.sin(turn + side)}`;
          return (
            <g key={index}>
              <Stroke path={points.map(({ x, y }, step) => `${step === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ")} drawn={drawn} color={accent} width={lineWidth} />
              <Stroke path={`M${tip(0.6)} L ${last.x} ${last.y} L ${tip(-0.6)}`} drawn={Math.max(0, drawn * 3 - 2)} color={accent} width={lineWidth} />
            </g>
          );
        })}
      </svg>
    </>
  );
}
