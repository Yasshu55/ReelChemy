import { textWidth } from "../measure.ts";

/** Words as a line of their own: a capital first, and no mark at the end. */
export function writeLine(words: readonly { text: string }[]): string {
  const text = words.map((word) => word.text).join(" ").replace(/(?<=.)[.,;:]+$/u, "");
  return text.charAt(0).toLocaleUpperCase("en") + text.slice(1);
}

/** The largest size up to `wanted` at which a line fits. */
export const fitLine = (text: string, wanted: number, width: number) =>
  Math.min(wanted, (width * 0.97) / Math.max(textWidth(text, "sans"), 0.1));

/** The height of a line of running text, in units of its size. */
export const LINE_HEIGHT = 1.2;

export interface Fitted {
  size: number;
  /** The words of each line, by position. */
  lines: number[][];
}

/**
 * Breaks words into lines, as large as they fit into the space. Worked out
 * from letter widths, so the preview and the export break alike.
 */
export function fitWords(words: readonly string[], { size: wanted, width, height, lines: most }: { size: number; width: number; height: number; lines: number }): Fitted {
  const space = textWidth(" ", "sans");
  const widths = words.map((word) => textWidth(word, "sans"));
  // A little less than the space, because a browser rounds.
  const room = width * 0.97;
  for (let size = wanted; ; size *= 0.95) {
    const lines: number[][] = [];
    let used = 0;
    widths.forEach((own, index) => {
      const line = lines.at(-1);
      if (line && (used + space + own) * size <= room) {
        line.push(index);
        used += space + own;
      } else {
        lines.push([index]);
        used = own;
      }
    });
    const isInside = lines.length <= most && lines.length * size * LINE_HEIGHT <= height && widths.every((own) => own * size <= room);
    if (isInside || size < 14) return { size, lines };
  }
}
