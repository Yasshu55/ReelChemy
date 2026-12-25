// Finds the outline of the people in one picture (models/NOTICE.md), and fits
// it to the edges that the picture really has.
import { readFileSync } from "node:fs";
import type { Layer } from "../faces/network.ts";
import { runModel } from "./network.ts";
import { type Model, readModel } from "./tflite.ts";

/** Red, green and blue of every pixel. */
export interface Picture {
  pixels: Uint8Array;
  width: number;
  height: number;
}
/** In pixels. */
export interface Region {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** How sure it is that each pixel is a person, from 0 to 1, in SIDE x SIDE steps over the region. */
export type Guess = Float32Array;

export const SIDE = 256;
/** How far the edge may move to find the real one, in pixels of the small picture below. */
const REACH = 5;
/** Differences in brightness below its root count as noise. */
const NOISE = 0.0006;
/** Less than the first is nobody, more than the second is a person. */
const [NOBODY, SOMEBODY] = [0.12, 0.88];

let model: Model | undefined;
const load = () => (model ??= readModel(readFileSync(new URL("../../models/selfie_segmenter.tflite", import.meta.url))));

/** The mean color of the pixels that each step covers. */
function sample({ pixels, width }: Picture, region: Region): Layer {
  const data = new Float32Array(SIDE * SIDE * 3);
  const edges = (from: number, length: number) =>
    Array.from({ length: SIDE }, (_, i) => {
      const start = Math.floor(from + (i * length) / SIDE);
      return [start, Math.max(start + 1, Math.floor(from + ((i + 1) * length) / SIDE))] as const;
    });
  const columns = edges(region.x, region.width);
  let at = 0;
  for (const [top, bottom] of edges(region.y, region.height)) {
    for (const [left, right] of columns) {
      let [r, g, b] = [0, 0, 0];
      for (let y = top; y < bottom; y += 1) {
        for (let from = (y * width + left) * 3, end = (y * width + right) * 3; from < end; from += 3) {
          r += pixels[from]!;
          g += pixels[from + 1]!;
          b += pixels[from + 2]!;
        }
      }
      const share = 1 / (255 * (bottom - top) * (right - left));
      data[at] = r * share;
      data[at + 1] = g * share;
      data[at + 2] = b * share;
      at += 3;
    }
  }
  return { width: SIDE, height: SIDE, channels: 3, data };
}

export const guess = (picture: Picture, region: Region): Guess => runModel(load(), sample(picture, region)).data;

/** The mean of the square around every value. */
function blur(from: Float32Array, width: number, height: number, reach: number): Float32Array {
  const across = new Float32Array(from.length);
  for (let y = 0; y < height; y += 1) {
    const line = y * width;
    let [sum, count] = [0, 0];
    for (let x = 0; x < reach; x += 1, count += 1) sum += from[line + x]!;
    for (let x = 0; x < width; x += 1) {
      if (x + reach < width) [sum, count] = [sum + from[line + x + reach]!, count + 1];
      if (x > reach) [sum, count] = [sum - from[line + x - reach - 1]!, count - 1];
      across[line + x] = sum / count;
    }
  }
  const to = new Float32Array(from.length);
  const sums = new Float64Array(width);
  let count = 0;
  const add = (y: number, sign: number) => {
    for (let x = 0; x < width; x += 1) sums[x] = sums[x]! + sign * across[y * width + x]!;
    count += sign;
  };
  for (let y = 0; y < reach; y += 1) add(y, 1);
  for (let y = 0; y < height; y += 1) {
    if (y + reach < height) add(y + reach, 1);
    if (y > reach) add(y - reach - 1, -1);
    for (let x = 0; x < width; x += 1) to[y * width + x] = sums[x]! / count;
  }
  return to;
}

/** For each of `length` places: the two values it lies between, and how near the second is. */
function places(length: number, from: number, at: (index: number) => number) {
  const [low, high, share] = [new Int32Array(length), new Int32Array(length), new Float32Array(length)];
  for (let i = 0; i < length; i += 1) {
    const exact = Math.min(from - 1, Math.max(0, at(i)));
    low[i] = Math.floor(exact);
    high[i] = Math.min(from - 1, low[i]! + 1);
    share[i] = exact - low[i]!;
  }
  return { low, high, share };
}

/**
 * A guided filter: around every pixel it explains the guess by the brightness
 * of the picture, so the outline comes to lie on the edge of the person. Works
 * on half the size, and takes the detail from the full picture.
 *
 * @returns 0 to 255 for every pixel of the picture
 */
export function fit({ pixels, width, height }: Picture, region: Region, guessed: Guess): Uint8Array {
  const [w, h] = [Math.ceil(width / 2), Math.ceil(height / 2)];
  const size = w * h;
  const brightness = (from: number) => (pixels[from]! * 0.299 + pixels[from + 1]! * 0.587 + pixels[from + 2]! * 0.114) / 255;
  const [light, person, both, square] = [new Float32Array(size), new Float32Array(size), new Float32Array(size), new Float32Array(size)];
  const across = places(w, SIDE, (x) => ((x * 2 + 1 - region.x) / region.width) * SIDE - 0.5);
  const down = places(h, SIDE, (y) => ((y * 2 + 1 - region.y) / region.height) * SIDE - 0.5);
  for (let y = 0, i = 0; y < h; y += 1) {
    const [top, below] = [y * 2 * width, Math.min(height - 1, y * 2 + 1) * width];
    const isRow = y * 2 + 1 >= region.y && y * 2 <= region.y + region.height;
    const [upper, lower, share] = [down.low[y]! * SIDE, down.high[y]! * SIDE, down.share[y]!];
    for (let x = 0; x < w; x += 1, i += 1) {
      const [left, right] = [x * 2, Math.min(width - 1, x * 2 + 1)];
      const l = (brightness((top + left) * 3) + brightness((below + right) * 3)) / 2;
      light[i] = l;
      square[i] = l * l;
      if (!isRow || right < region.x || left > region.x + region.width) continue;
      const [a, b, t] = [across.low[x]!, across.high[x]!, across.share[x]!];
      const p = (guessed[upper + a]! * (1 - t) + guessed[upper + b]! * t) * (1 - share) + (guessed[lower + a]! * (1 - t) + guessed[lower + b]! * t) * share;
      person[i] = p;
      both[i] = l * p;
    }
  }
  const mean = (values: Float32Array) => blur(values, w, h, REACH);
  const [meanLight, meanPerson, meanBoth, meanSquare] = [mean(light), mean(person), mean(both), mean(square)];
  const [slope, base] = [new Float32Array(size), new Float32Array(size)];
  for (let i = 0; i < size; i += 1) {
    const [l, p] = [meanLight[i]!, meanPerson[i]!];
    const steep = (meanBoth[i]! - l * p) / (meanSquare[i]! - l * l + NOISE);
    slope[i] = steep;
    base[i] = p - steep * l;
  }
  const [slopes, bases] = [mean(slope), mean(base)];

  const result = new Uint8Array(width * height);
  const wide = places(width, w, (x) => (x - 0.5) / 2);
  const high = places(height, h, (y) => (y - 0.5) / 2);
  for (let y = 0, at = 0; y < height; y += 1) {
    const [upper, lower, share] = [high.low[y]! * w, high.high[y]! * w, high.share[y]!];
    const near = Math.min(h - 1, y >> 1) * w;
    for (let x = 0; x < width; x += 1, at += 1) {
      // Far from any edge there is nothing to fit.
      const flat = meanPerson[near + (x >> 1)]!;
      if (flat < 0.004) continue;
      if (flat > 0.996) {
        result[at] = 255;
        continue;
      }
      const [a, b, t] = [wide.low[x]!, wide.high[x]!, wide.share[x]!];
      const steep = (slopes[upper + a]! * (1 - t) + slopes[upper + b]! * t) * (1 - share) + (slopes[lower + a]! * (1 - t) + slopes[lower + b]! * t) * share;
      const start = (bases[upper + a]! * (1 - t) + bases[upper + b]! * t) * (1 - share) + (bases[lower + a]! * (1 - t) + bases[lower + b]! * t) * share;
      const value = Math.min(1, Math.max(0, (steep * brightness(at * 3) + start - NOBODY) / (SOMEBODY - NOBODY)));
      result[at] = Math.round(255 * value * value * (3 - 2 * value));
    }
  }
  return result;
}
