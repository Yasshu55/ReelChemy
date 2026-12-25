import type { CSSProperties } from "react";
import { DESIGN_FONT } from "../fonts.ts";
import { SANS_SPACING } from "../measure.ts";
import type { Theme } from "../theme.ts";
import type { Box } from "./stage.ts";

/** What every element of a scene gets. */
export interface ElementProps {
  box: Box;
  frame: number;
  /** When it appears. */
  startFrame: number;
  /** When its scene ends. */
  endFrame: number;
  /** It was seen before, so it comes back as it was left. */
  isReturning: boolean;
  /** The color of the style, readable on paper. */
  accent: string;
  theme: Theme;
}

/** Words that a graphic writes, with the frame at which each is said. */
export type SaidWords = readonly { text: string; startFrame: number }[];

/** What elements of several parts get besides. */
export interface RowProps {
  rows: readonly SaidWords[];
  /** When each part comes. */
  partFrames: readonly number[];
}

export const LETTERS: CSSProperties = { fontFamily: DESIGN_FONT, fontWeight: 800, letterSpacing: `${SANS_SPACING}em`, whiteSpace: "nowrap" };
export const at = ({ x, y, width, height }: Box): CSSProperties => ({ position: "absolute", left: x, top: y, width, height });

/** A small card on the paper, or a field on the large card of a style that has one. */
export function tile({ colors, graphics }: Theme, border?: string): CSSProperties {
  return graphics.panel
    ? { borderRadius: 20, backgroundColor: colors.paper, border: `4px solid ${border ?? colors.paper}`, boxSizing: "border-box" }
    : { borderRadius: 26, backgroundColor: colors.sheet, border: `4px solid ${border ?? colors.line}`, boxSizing: "border-box" };
}
/** How much of a part shows before it is said, so that its place is clear. */
export const WAITING = 0.4;

/** The part that was said last, or -1. */
export const newestOf = (partFrames: readonly number[], frame: number) =>
  partFrames.reduce((best, from, index) => (from <= frame && from >= (partFrames[best] ?? -1) ? index : best), -1);
