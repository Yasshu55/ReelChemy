import type { Box, Stage } from "./stage.ts";

const CARD_GAP = 26;

/**
 * Where the clips of one scene are: below each other in a high picture, next
 * to each other in a wide one. Each makes room for the next, so no part of the
 * picture ever waits empty.
 *
 * @param arrived how far each one has come, from 0 to 1
 */
export function placeStack(arrived: readonly number[], { layouts, theme, width, height }: Stage): Box[] {
  const area = layouts.cover.graphic;
  const total = arrived.reduce((sum, share) => sum + share, 0);
  const isHigh = height > width;
  const gap = theme.graphics.clips === "cards" ? CARD_GAP : 0;
  const gaps = arrived.map((share, index) => (index === 0 ? 0 : gap * share));
  const free = (isHigh ? area.height : area.width) - gaps.reduce((sum, one) => sum + one, 0);
  let at = isHigh ? area.y : area.x;
  return arrived.map((share, index) => {
    const length = total === 0 ? 0 : (free * share) / total;
    at += gaps[index]!;
    const box = isHigh ? { ...area, y: at, height: length } : { ...area, x: at, width: length };
    at += length;
    return box;
  });
}
