import type { EdlV1, Face, View } from "@reelchemy/edl";
import type { Box } from "./stage.ts";

/*
 * Puts people into a window (SPEC.md §7.7). One rule goes before all others: a
 * face is completely in the picture or completely out of it. If no crop can do
 * that, the whole picture is shown.
 */

type Size = { width: number; height: number };
/** A part of the window with a part of the picture in it. */
export interface Pane {
  /** In the window. */
  box: Box;
  /** In the picture, with the shape of the box. */
  crop: Box;
  /** The people in it with a little air, in the picture. Null if it shows whatever is there. */
  people: Box | null;
  /** A blurred copy that fills what the picture leaves empty. */
  isBackdrop?: boolean;
}
/** A strip of the window that a caption covers, as shares of its height. */
export type Strip = { top: number; bottom: number } | null;

/** Air around a face, in shares of its size. The detector's box ends at the hairline. */
const AIR = [
  { top: 0.6, side: 0.4, bottom: 0.35 },
  { top: 0.35, side: 0.15, bottom: 0.12 },
  { top: 0.2, side: 0.12, bottom: 0.1 },
];
/** How far a crop may go into the picture. Beyond that it gets soft. */
const CLOSEST = 0.34;
/** Not as far only to keep a face away from the caption. */
const CLOSEST_FOR_CAPTION = 0.5;
const STEP = 0.02;
/** People move above the caption if this share of the window is there. */
const LEAST_ROOM = 0.5;
/** Where the middle of a face goes, from the top. */
const FACE_LINE = 0.4;
/** Two shapes that differ less than this count as the same. */
const SAME_SHAPE = 0.02;

const right = ({ x, width }: Box) => x + width;
const bottom = ({ y, height }: Box) => y + height;
const touches = (a: Box, b: Box) => a.x < right(b) && b.x < right(a) && a.y < bottom(b) && b.y < bottom(a);

function around(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return { x, y, width: Math.max(...boxes.map(right)) - x, height: Math.max(...boxes.map(bottom)) - y };
}
/** A face with air, as far as the picture goes. */
function withAir(face: Box, air: (typeof AIR)[number], picture: Size): Box {
  const x = Math.max(0, face.x - face.width * air.side);
  const y = Math.max(0, face.y - face.height * air.top);
  return {
    x,
    y,
    width: Math.min(picture.width, right(face) + face.width * air.side) - x,
    height: Math.min(picture.height, bottom(face) + face.height * air.bottom) - y,
  };
}

/**
 * The largest crop in a shape that holds these faces and no part of another
 * one. With a strip, the faces are also kept out of it.
 */
function cropAround(faces: readonly Box[], others: readonly Box[], picture: Size, shape: number, strip: Strip): Box | null {
  const largest = Math.min(picture.width, picture.height * shape);
  const all = around(faces);
  for (const air of AIR) {
    const held = around(faces.map((face) => withAir(face, air, picture)));
    const strangers = others.map((face) => withAir(face, AIR.at(-1)!, picture));
    for (let share = 1; share >= (strip ? CLOSEST_FOR_CAPTION : CLOSEST); share -= STEP) {
      const width = largest * share;
      const height = width / shape;
      if (width < held.width || height < held.height) break;
      const [minX, maxX] = [Math.max(0, right(held) - width), Math.min(picture.width - width, held.x)];
      const [minY, maxY] = [Math.max(0, bottom(held) - height), Math.min(picture.height - height, held.y)];
      const idealX = held.x + held.width / 2 - width / 2;
      const idealY = all.y + all.height / 2 - height * FACE_LINE;
      const near = (ideal: number, min: number, max: number, edges: number[]) =>
        [Math.min(max, Math.max(min, ideal)), ...edges.filter((edge) => edge >= min && edge <= max)];
      const xs = near(idealX, minX, maxX, strangers.flatMap((one) => [right(one), one.x - width]));
      const ys = near(idealY, minY, maxY, [
        ...strangers.flatMap((one) => [bottom(one), one.y - height]),
        ...(strip ? [bottom(all) - strip.top * height, all.y - strip.bottom * height] : []),
      ]);
      const best = xs
        .flatMap((x) => ys.map((y): Box => ({ x, y, width, height })))
        .filter((crop) => {
          if (strangers.some((one) => touches(crop, one))) return false;
          if (!strip) return true;
          return bottom(all) <= crop.y + strip.top * height + 0.01 || all.y >= crop.y + strip.bottom * height - 0.01;
        })
        .sort((a, b) => Math.hypot(a.x - idealX, a.y - idealY) - Math.hypot(b.x - idealX, b.y - idealY))[0];
      if (best) return best;
    }
  }
  return null;
}

/** Equal parts of a window: rows if it is high, columns if it is wide, and four in a square. */
function divideWindow({ width, height }: Size, count: number): Box[] {
  const isHigh = height >= width;
  const [columns, rows] = count === 4 ? [2, 2] : isHigh ? [1, count] : [count, 1];
  return Array.from({ length: count }, (_, index) => ({
    x: ((index % columns) * width) / columns,
    y: (Math.floor(index / columns) * height) / rows,
    width: width / columns,
    height: height / rows,
  }));
}

/** The middle of the picture in this shape. */
export function middle(picture: Size, shape: number): Box {
  const width = Math.min(picture.width, picture.height * shape);
  const height = width / shape;
  return { x: (picture.width - width) / 2, y: (picture.height - height) / 2, width, height };
}

/** Everything, made smaller until it fits, over a blurred copy of itself. */
function wholePicture(window: Size, picture: Size, people: Box | null): Pane[] {
  const shape = window.width / window.height;
  const full = { x: 0, y: 0, width: window.width, height: window.height };
  const isSame = Math.abs(shape / (picture.width / picture.height) - 1) < SAME_SHAPE;
  if (isSame) return [{ box: full, crop: middle(picture, shape), people }];
  const scale = Math.min(window.width / picture.width, window.height / picture.height);
  const [width, height] = [picture.width * scale, picture.height * scale];
  return [
    { box: { x: (window.width - width) / 2, y: (window.height - height) / 2, width, height }, crop: { x: 0, y: 0, ...picture }, people },
    { box: full, crop: middle(picture, shape), people: null, isBackdrop: true },
  ];
}

/** The part of a strip that lies in a pane, as shares of the pane. */
function stripIn(strip: Strip, box: Box, window: Size): Strip {
  if (!strip) return null;
  const top = (strip.top * window.height - box.y) / box.height;
  const end = (strip.bottom * window.height - box.y) / box.height;
  return end <= 0 || top >= 1 ? null : { top, bottom: end };
}

/**
 * How a shot of the source fills a window. The first pane is always there, so
 * the video in it never restarts.
 */
export function framePeople(
  { faces, show }: Pick<View, "faces" | "show">,
  picture: Size,
  window: Size,
  strip: Strip = null,
  focus?: EdlV1["speakerFocus"],
): Pane[] {
  const isSameShape = Math.abs(window.width / window.height / (picture.width / picture.height) - 1) < SAME_SHAPE;
  const boxes = faces.map(({ x, y, width, height }: Face): Box => ({
    x: (x / 100) * picture.width,
    y: (y / 100) * picture.height,
    width: (width / 100) * picture.width,
    height: (height / 100) * picture.height,
  }));
  const keep = (people: readonly Box[]) => around(people.map((person) => withAir(person, AIR.at(-1)!, picture)));
  const everybody = boxes.length === 0 ? null : keep(boxes);
  // If nothing has to be left out, the picture stays as it was filmed.
  if (show === "whole" || faces.length === 0 || (show === "all" && isSameShape && !focus)) return wholePicture(window, picture, everybody);
  const wanted = typeof show === "number" ? boxes.filter((_, index) => index === show) : boxes;
  const full = { x: 0, y: 0, width: window.width, height: window.height };
  if (focus && wanted.length === 1) {
    const crop = middle(picture, window.width / window.height);
    const place = (at: number, length: number, all: number) => Math.min(all - length, Math.max(0, (at / 100) * all - length / 2));
    return [{ box: full, crop: { ...crop, x: place(focus.x, crop.width, picture.width), y: place(focus.y, crop.height, picture.height) }, people: null }];
  }

  const together = (at: Strip, room: Size = full): Pane[] | null => {
    const others = boxes.filter((box) => !wanted.includes(box));
    const crop = cropAround(wanted, others, picture, room.width / room.height, at);
    return crop && [{ box: { x: 0, y: 0, width: room.width, height: room.height }, crop, people: keep(wanted) }];
  };
  const apart = (at: Strip, room: Size = full): Pane[] | null => {
    if (wanted.length < 2 || wanted.length > 4) return null;
    const panes = divideWindow(room, wanted.length).map((box, index): Pane | null => {
      const person = wanted[index]!;
      const crop = cropAround([person], boxes.filter((other) => other !== person), picture, box.width / box.height, stripIn(at, box, window));
      return crop && { box, crop, people: keep([person]) };
    });
    return panes.every((pane) => pane !== null) ? panes : null;
  };
  /** All people above the caption. They get smaller, and it stays where it is. */
  const above = ({ top }: { top: number }): Pane[] | null => {
    if (top < LEAST_ROOM) return null;
    const room = { width: window.width, height: window.height * top };
    const panes = together(null, room) ?? apart(null, room);
    return panes && [...panes, { box: full, crop: middle(picture, window.width / window.height), people: null, isBackdrop: true }];
  };
  return (strip && (together(strip) ?? apart(strip) ?? above(strip))) ?? together(null) ?? apart(null) ?? wholePicture(window, picture, everybody);
}

/**
 * What a window shows on its way from one pane to another. A face that is in
 * both crops is in every crop between them, and in any larger one.
 */
export function betweenPanes(from: Pane, to: Pane, share: number, window: Size, picture: Size): Pane {
  const mix = (a: number, b: number) => a + (b - a) * share;
  const [a, b] = [from.crop, to.crop];
  const held = { x: mix(a.x, b.x), y: mix(a.y, b.y), width: mix(a.width, b.width), height: mix(a.height, b.height) };
  const shape = window.width / window.height;
  // Larger rather than smaller, as far as the picture goes.
  const width = Math.min(Math.max(held.width, held.height * shape), picture.width, picture.height * shape);
  const height = width / shape;
  const along = (at: number, length: number, wanted: number, all: number) => Math.min(all - wanted, Math.max(0, at + (length - wanted) / 2));
  return {
    box: { x: 0, y: 0, width: window.width, height: window.height },
    crop: { x: along(held.x, held.width, width, picture.width), y: along(held.y, held.height, height, picture.height), width, height },
    people: to.people,
  };
}

/** Moves closer to the people in a pane, but never so close that one is cut. */
export function zoomInto(pane: Pane, zoom: number): Box {
  const { crop, people } = pane;
  if (zoom <= 1 || pane.isBackdrop) return crop;
  const target = people ?? { x: crop.x + crop.width / 2, y: crop.y + crop.height / 2, width: 0, height: 0 };
  const [x, y] = [target.x + target.width / 2, target.y + target.height / 2];
  const limit = (free: number, needed: number) => (needed <= 0 ? Infinity : free / needed);
  const by = Math.max(1, Math.min(
    zoom,
    limit(x - crop.x, target.width / 2),
    limit(right(crop) - x, target.width / 2),
    limit(y - crop.y, target.height / 2),
    limit(bottom(crop) - y, target.height / 2),
  ));
  return { x: x - (x - crop.x) / by, y: y - (y - crop.y) / by, width: crop.width / by, height: crop.height / by };
}
