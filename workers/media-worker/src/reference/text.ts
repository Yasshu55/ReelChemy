// Finds lines that look like print in one gray picture. No letter is read: a
// line is a row of narrow strokes of one brightness on another, with gaps
// between them. Which gaps are between words is decided later, when the line
// is compared with the speech (packages/edl/src/reference.ts).
import type { SeenLine } from "@reelchemy/edl";

export interface GrayPicture {
  pixels: Uint8Array;
  width: number;
  height: number;
}

/** From one side of a stroke to the other the brightness changes at least this much. */
const EDGE = 60;
/** An edge is spread over this many pixels. */
const SPREAD = 2;
/** The widest stroke of a letter, as a share of the width of the picture. */
const STROKE = 0.032;
/** Fewer strokes than this next to each other are no print. */
const LEAST_STROKES = 3;
/** The height of small letters, as a share of the height of the picture. */
const LETTERS = { least: 0.009, most: 0.09 };
/** The widest gaps are between words. More than these no line has. */
const MOST_GAPS = 11;
/** A few pixels of the picture behind do not fill a gap. */
const EMPTY = 0.05;
/** A letter differs from the brightness of its line by no more. */
const SAME = 45;
/** How much of a line its letters cover. A window or a wall covers more. */
const COVER = { least: 0.12, most: 0.72 };

interface Stroke {
  from: number;
  to: number;
  light: number;
}

/** Narrow runs in a row that are brighter (or darker) than both of their sides. */
function strokesIn({ pixels, width }: GrayPicture, y: number, sign: 1 | -1, widest: number): Stroke[] {
  const at = (x: number) => sign * pixels[y * width + x]!;
  const strokes: Stroke[] = [];
  let start = -1;
  for (let x = SPREAD; x < width; x += 1) {
    const step = at(x) - at(x - SPREAD);
    if (step >= EDGE) {
      // The steepest place counts, so a soft edge does not begin twice.
      if (start < 0 || x - start > SPREAD) start = x;
    } else if (step <= -EDGE && start >= 0) {
      const to = x - 1;
      if (to - start <= widest) strokes.push({ from: start, to: Math.max(start, to - 1), light: pixels[y * width + Math.floor((start + to) / 2)]! });
      start = -1;
    }
  }
  return strokes;
}

const median = (values: readonly number[]) => values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** Rows of strokes that lie below each other, as one box. */
interface Block {
  top: number;
  bottom: number;
  left: number;
  right: number;
  strokes: number;
  lights: number[];
}

function blocksIn(picture: GrayPicture, sign: 1 | -1): Block[] {
  const { width, height } = picture;
  const [widest, reach] = [Math.max(3, STROKE * width), LETTERS.most * height * 0.7];
  const [open, done]: [Block[], Block[]] = [[], []];
  for (let y = 0; y < height; y += 1) {
    // Strokes that are near each other are one piece of a line.
    const pieces: Stroke[][] = [];
    for (const stroke of strokesIn(picture, y, sign, widest)) {
      const piece = pieces.at(-1);
      const last = piece?.at(-1);
      if (piece && last && stroke.from - last.to <= reach && Math.abs(stroke.light - last.light) <= SAME) piece.push(stroke);
      else pieces.push([stroke]);
    }
    for (const piece of pieces) {
      if (piece.length < LEAST_STROKES) continue;
      const [left, right] = [piece[0]!.from, piece.at(-1)!.to];
      const lights = piece.map(({ light }) => light);
      const above = open.find((block) => left <= block.right && right >= block.left && Math.abs(median(block.lights) - median(lights)) <= SAME);
      if (above) {
        Object.assign(above, { bottom: y, left: Math.min(above.left, left), right: Math.max(above.right, right), strokes: above.strokes + piece.length });
        if (above.lights.length < 400) above.lights.push(...lights);
      } else {
        open.push({ top: y, bottom: y, left, right, strokes: piece.length, lights });
      }
    }
    for (const block of open.filter(({ bottom }) => y - bottom >= 2)) {
      open.splice(open.indexOf(block), 1);
      done.push(block);
    }
  }
  return [...done, ...open];
}

/** A block with the gaps between its letters. Null if it is no print. */
function toLine({ pixels, width, height }: GrayPicture, { top, bottom, left, right, lights }: Block): SeenLine | null {
  const tall = bottom - top + 1;
  if (tall < LETTERS.least * height || tall > LETTERS.most * height || right - left < tall) return null;
  const light = median(lights);
  const isFilled: boolean[] = [];
  let covered = 0;
  for (let x = left; x <= right; x += 1) {
    let count = 0;
    for (let y = top; y <= bottom; y += 1) if (Math.abs(pixels[y * width + x]! - light) <= SAME) count += 1;
    isFilled.push(count > EMPTY * tall);
    covered += count;
  }
  const cover = covered / (isFilled.length * tall);
  if (cover < COVER.least || cover > COVER.most) return null;
  const gaps: { x: number; width: number }[] = [];
  let end = -1;
  isFilled.forEach((filled, x) => {
    if (!filled) return;
    if (end >= 0 && x - end > 1) gaps.push({ x: ((left + end + 1) / width) * 100, width: ((x - end - 1) / width) * 100 });
    end = x;
  });
  return {
    y: (top / height) * 100, height: (tall / height) * 100, x: (left / width) * 100, width: ((right - left + 1) / width) * 100,
    gaps: gaps.sort((a, b) => b.width - a.width).slice(0, MOST_GAPS),
  };
}

/** From top to bottom. Letters with an outline can be found twice, bright and dark. */
export function findTextLines(picture: GrayPicture): SeenLine[] {
  return ([1, -1] as const)
    .flatMap((sign) => blocksIn(picture, sign))
    .flatMap((block) => toLine(picture, block) ?? [])
    .sort((a, b) => a.y - b.y);
}
