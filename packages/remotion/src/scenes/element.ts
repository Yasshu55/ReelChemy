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
