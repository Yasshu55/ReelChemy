// How hard a model thinks (SPEC.md §7.8). It is sent as it is set.

export const REASONING_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/** Claude always thinks, so it has nothing below "low". */
export const CLAUDE_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number];

/** Never "max", which costs much more. */
export const DEFAULT_REASONING = "high";

/**
 * What each vendor knows, read in its documentation on 2026-12-26. One model
 * may know fewer, and then the vendor refuses the call.
 */
export const EFFORTS_OF: Record<"anthropic" | "openai" | "google" | "local-cli", readonly ReasoningLevel[]> = {
  anthropic: CLAUDE_EFFORTS,
  "local-cli": CLAUDE_EFFORTS,
  openai: REASONING_LEVELS,
  google: ["none", "minimal", "low", "medium", "high", "xhigh"],
};

/** The settings refuse any other level for Claude before this is asked. */
export function claudeEffort(reasoning: ReasoningLevel): ClaudeEffort {
  const effort = CLAUDE_EFFORTS.find((level) => level === reasoning);
  if (!effort) throw new Error(`Claude has no effort "${reasoning}"`);
  return effort;
}
