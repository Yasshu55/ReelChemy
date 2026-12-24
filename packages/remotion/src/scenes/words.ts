import { textWidth } from "../measure.ts";

/** Words as a line of their own: a capital first, and no mark at the end. */
export function writeLine(words: readonly { text: string }[]): string {
  const text = words.map((word) => word.text).join(" ").replace(/(?<=.)[.,;:]+$/u, "");
  return text.charAt(0).toLocaleUpperCase("en") + text.slice(1);
}

/** The largest size up to `wanted` at which a line fits. */
export const fitLine = (text: string, wanted: number, width: number) =>
  Math.min(wanted, (width * 0.97) / Math.max(textWidth(text, "sans"), 0.1));
