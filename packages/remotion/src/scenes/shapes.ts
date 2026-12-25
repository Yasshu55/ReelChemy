import { LINE_SHAPES } from "@reelchemy/edl";

export type LineShape = (typeof LINE_SHAPES)[number];

/** How high each line is along the way. Both go from 0 to 1. They stand for no figures. */
const HEIGHTS: Record<LineShape, (along: number) => number> = {
  rising: (t) => 0.05 + 0.9 * t ** 1.6,
  falling: (t) => 0.05 + 0.9 * (1 - t) ** 1.6,
  flat: () => 0.4,
  peak: (t) => 0.05 + 0.9 * Math.sin(Math.PI * t) ** 1.4,
  dip: (t) => 0.95 - 0.9 * Math.sin(Math.PI * t) ** 1.4,
  late: (t) => 0.08 + 0.87 * t ** 5,
};
export const heightAt = (shape: LineShape, along: number) => HEIGHTS[shape](Math.min(1, Math.max(0, along)));

const POINTS = 48;
/** The line from its start to `until`, in a box whose top left corner is 0, 0. */
export function linePath(shape: LineShape, width: number, height: number, until = 1): string {
  const count = Math.max(2, Math.ceil(POINTS * until) + 1);
  return Array.from({ length: count }, (_, index) => {
    const along = (until * index) / (count - 1);
    return `${index === 0 ? "M" : "L"}${(along * width).toFixed(1)} ${((1 - heightAt(shape, along)) * height).toFixed(1)}`;
  }).join(" ");
}
