// The one contract for every model. Callers never see a vendor's format.
import type { ReasoningLevel } from "./effort";
import type { CallStep } from "./limits";

export interface LlmMessage {
  role: "user" | "assistant";
  content: string;
  /** Only for a provider that can see. In the order in which the text names them. */
  images?: LlmImage[];
}

export interface LlmImage {
  type: "image/png" | "image/jpeg";
  base64: string;
}

export interface LlmRequest {
  /** What the call is for. */
  step: CallStep;
  /**
   * The same for every call of this kind, so it is cached. No dates, IDs or
   * random order. Must ask for JSON in words, or some vendors refuse JSON mode.
   */
  system: string;
  /** The style of the video, if the call needs it. Cached too, and the same for all calls of one run. */
  style?: string;
  messages: LlmMessage[];
  /** With the thoughts. See limits.ts, also for the time. */
  maxOutputTokens: number;
  timeoutMs: number;
  /** Ends the call early, for example when the browser has gone. */
  signal?: AbortSignal;
}

/**
 * Null means the vendor did not say. It never means zero. No token is counted
 * in two of the input fields.
 */
export interface LlmUsage {
  uncachedInputTokens: number | null;
  /** Written to a cache that lasts 5 minutes, or as long as the vendor's shortest. */
  cacheWriteTokens: number | null;
  /** Written to a cache that lasts an hour, which costs more. */
  cacheWriteHourTokens: number | null;
  cacheReadTokens: number | null;
  /** Includes the thinking tokens, as vendors bill them. */
  outputTokens: number | null;
  thinkingTokens: number | null;
  /** What the provider itself says. Only Claude Code does. */
  reportedCostUsd: number | null;
}

/** All input together, cached or not. */
export function allInput({ uncachedInputTokens, cacheWriteTokens, cacheWriteHourTokens, cacheReadTokens }: LlmUsage): number | null {
  const known = [uncachedInputTokens, cacheWriteTokens, cacheWriteHourTokens, cacheReadTokens].filter((count) => count !== null);
  return known.length === 0 ? null : known.reduce((sum, count) => sum + count, 0);
}

/** For a vendor that takes one text. The style comes last, so the start is always the same. */
export const wholeSystem = ({ system, style }: Pick<LlmRequest, "system" | "style">) => (style ? `${system}\n\n${style}` : system);

export interface LlmAnswer {
  /** A complete answer that should be JSON. The caller must validate it. */
  text: string;
  usage: LlmUsage;
  latencyMs: number;
}

export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  /** How hard it thinks. */
  readonly effort: ReasoningLevel;
  /** Whether messages may hold images. */
  readonly canSee?: boolean;
  /** Throws only LlmError. */
  generate(request: LlmRequest): Promise<LlmAnswer>;
}

export type LlmErrorCode =
  | "llm_timeout"
  | "llm_cancelled"
  /** Too many requests, or no credit left. */
  | "llm_limited"
  /** The vendor refused the key, the model or the request. */
  | "llm_rejected"
  | "llm_unavailable"
  /** The answer hit the output budget, so its end is missing. */
  | "llm_truncated"
  /** The vendor's safety filter stopped the answer. */
  | "llm_filtered"
  | "llm_bad_answer";

export const NO_USAGE: LlmUsage = {
  uncachedInputTokens: null,
  cacheWriteTokens: null,
  cacheWriteHourTokens: null,
  cacheReadTokens: null,
  outputTokens: null,
  thinkingTokens: null,
  reportedCostUsd: null,
};

/**
 * Safe to log. It never holds the prompt, the answer, the key or the vendor's
 * own error, because that can repeat them. A failed call can still cost money,
 * so its usage is kept.
 */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly latencyMs: number;
  readonly status: number | null;
  readonly usage: LlmUsage;
  constructor(
    code: LlmErrorCode,
    latencyMs: number,
    { status = null, usage = NO_USAGE }: { status?: number | null; usage?: LlmUsage } = {},
  ) {
    super(status === null ? code : `${code} (HTTP ${status})`);
    this.name = "LlmError";
    this.code = code;
    this.latencyMs = latencyMs;
    this.status = status;
    this.usage = usage;
  }
}
