// What a call would cost through the vendor's API (SPEC.md §7.11). Prices
// change, so each row says from when, and if known until when, it holds. A model
// without a row has no cost here, never a guess.
import type { LlmUsage } from "./types";

interface Price {
  /** The day on which the price was read. Calls before it use it too. */
  read: string;
  /** From this day (UTC) another price holds, so this row ends. */
  until?: string;
  /** Above this many input tokens a call costs more, so this row does not count. */
  maxInput?: number;
  /** All in USD for a million tokens. */
  input: number;
  /** Left out if the vendor does not charge for writing to its cache. */
  cacheWrite?: number;
  cacheWriteHour?: number;
  cacheRead: number;
  /** With the thinking tokens. */
  output: number;
}

const READ = "2026-12-26";
/** From here on Google charges for writing to the cache too, and its count may be missing. */
const GEMINI_4_ENDS = "2027-01-12";
const openai = (input: number, cacheRead: number, output: number, cacheWrite?: number): Price => ({
  read: READ, maxInput: 272_000, input, cacheRead, output, ...(cacheWrite === undefined ? {} : { cacheWrite }),
});
const gemini = (input: number, cacheRead: number, output: number, until?: string): Price => ({
  read: READ, input, cacheRead, output, ...(until ? { until } : {}),
});

export const PRICES: Record<string, readonly Price[]> = {
  // https://platform.claude.com/docs/en/about-claude/pricing, read on 2026-12-26.
  "claude-sonnet-5-6": [{ read: READ, input: 2, cacheWrite: 2.5, cacheWriteHour: 4, cacheRead: 0.1, output: 10 }],
  "claude-opus-5-6": [{ read: READ, input: 4, cacheWrite: 5, cacheWriteHour: 8, cacheRead: 0.2, output: 20 }],
  "claude-haiku-5-5": [{ read: READ, maxInput: 100_000, input: 0.1, cacheWrite: 0.125, cacheWriteHour: 0.2, cacheRead: 0.01, output: 0.5 }],

  // https://developers.openai.com/api/docs/pricing, read on 2026-12-26: the
  // standard tier with a short context.
  "gpt-6.3-astra": [openai(8, 0.4, 40, 10)],
  "gpt-6.2-astra": [openai(8, 0.4, 40, 10)],
  "gpt-6.2-sol": [openai(2, 0.1, 10, 2.5)],
  "gpt-6.1-sol": [openai(2, 0.1, 10, 2.5)],
  "gpt-6.1-terra": [openai(1, 0.05, 5, 1.25)],
  "gpt-6-luna": [openai(0.1, 0.01, 0.5, 0.125)],
  "gpt-5.5": [openai(5, 0.5, 30)],
  "gpt-5.4": [openai(2.5, 0.25, 15)],
  "gpt-5.4-mini": [openai(0.75, 0.075, 4.5)],
  "gpt-5.1": [openai(1.25, 0.125, 10)],
  "gpt-4.1": [openai(2, 0.5, 8)],
  "gpt-4.1-mini": [openai(0.4, 0.1, 1.6)],
  "gpt-4o": [openai(2.5, 1.25, 10)],
  "gpt-4o-mini": [openai(0.15, 0.075, 0.6)],

  // https://ai.google.dev/gemini-api/docs/pricing, read on 2026-12-26: the
  // standard tier.
  "gemini-4-carbon": [gemini(4, 0.2, 20, GEMINI_4_ENDS)],
  "gemini-4-neon": [gemini(3, 0.15, 15, GEMINI_4_ENDS)],
  "gemini-4-hydrogen": [gemini(1.5, 0.075, 7.5, GEMINI_4_ENDS)],
  "gemini-3.8-flash": [gemini(0.75, 0.075, 3.75, "2027-01-01"), gemini(1.5, 0.15, 7.5)],
  "gemini-3.6-flash": [gemini(0.75, 0.075, 3.75, "2027-01-01"), gemini(1.5, 0.15, 7.5)],
  "gemini-3.5-flash-lite": [gemini(0.3, 0.03, 2.5)],
};

/**
 * Null if the price or a count that it needs is not known. The same table
 * counts for Claude Code, whose own figure is kept next to it.
 */
export function costOf(model: string, usage: LlmUsage, at: number): number | null {
  const day = new Date(at).toISOString().slice(0, 10);
  const price = Object.hasOwn(PRICES, model) ? PRICES[model]!.find(({ until }) => until === undefined || day < until) : undefined;
  const { uncachedInputTokens: input, outputTokens: output, cacheWriteTokens, cacheWriteHourTokens } = usage;
  if (!price || input === null || output === null) return null;
  // A vendor that charges for writing has to say how much was written.
  if (price.cacheWrite !== undefined && cacheWriteTokens === null) return null;
  const [written, hour, read] = [cacheWriteTokens ?? 0, cacheWriteHourTokens ?? 0, usage.cacheReadTokens ?? 0];
  if (hour > 0 && price.cacheWriteHour === undefined) return null;
  if (written > 0 && price.cacheWrite === undefined) return null;
  if (price.maxInput !== undefined && input + written + hour + read > price.maxInput) return null;
  const total = input * price.input + written * (price.cacheWrite ?? 0) + hour * (price.cacheWriteHour ?? 0) + read * price.cacheRead + output * price.output;
  return total / 1_000_000;
}
