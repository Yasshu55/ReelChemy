// Development only. Sends prompts to workers/media-worker/dev/cli-server.ts,
// which runs the AI tool. This file cannot start a program itself.
import { z } from "zod";
import type { WebEnv } from "../env";
import { signedHeaders } from "../webhook";
import { claudeEffort, type ReasoningLevel } from "./effort";
import { LlmError, type LlmErrorCode, type LlmProvider, NO_USAGE, wholeSystem } from "./types";

/** The server ends a call by itself, and then says what it used. */
const EXTRA_TIME_MS = 5_000;

const count = z.number().int().nonnegative().nullable();
const UsageSchema = z.object({
  uncachedInputTokens: count,
  cacheWriteTokens: count,
  cacheWriteHourTokens: count,
  cacheReadTokens: count,
  outputTokens: count,
  thinkingTokens: count,
  reportedCostUsd: z.number().nonnegative().nullable(),
});
const AnswerSchema = z.object({ text: z.string().min(1), usage: UsageSchema });
const CODES = [
  "llm_timeout",
  "llm_cancelled",
  "llm_limited",
  "llm_rejected",
  "llm_unavailable",
  "llm_truncated",
  "llm_filtered",
  "llm_bad_answer",
] as const satisfies readonly LlmErrorCode[];
const FailureSchema = z.object({ error: z.enum(CODES), usage: UsageSchema.optional() });

export function createLocalClient(
  env: WebEnv,
  { model, reasoning, fetch: send = fetch }: { model: string; reasoning: ReasoningLevel; fetch?: typeof fetch },
): LlmProvider {
  if (env.NODE_ENV !== "development" || env.ALLOW_LOCAL_CLI_LLM !== "true") {
    throw new Error("The local AI tool is for development only");
  }
  const effort = claudeEffort(reasoning);
  return {
    name: "local-cli",
    model,
    effort,
    canSee: true,
    async generate({ messages, signal, maxOutputTokens, timeoutMs, ...prompt }) {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const timeout = AbortSignal.timeout(timeoutMs + EXTRA_TIME_MS);
      const jobId = crypto.randomUUID();
      const body = Buffer.from(JSON.stringify({ jobId, model, effort, maxOutputTokens, timeoutMs: Math.ceil(timeoutMs), system: wholeSystem(prompt), messages }));
      let status: number;
      let value: unknown;
      try {
        const response = await send(`http://127.0.0.1:${env.LOCAL_CLI_PORT}/llm`, {
          method: "POST",
          headers: signedHeaders(env.WORKER_DISPATCH_KEY, {
            method: "POST",
            path: "/llm",
            jobId,
            body,
          }),
          body,
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        status = response.status;
        value = await response.json();
      } catch {
        if (signal?.aborted) throw new LlmError("llm_cancelled", elapsed());
        throw new LlmError(timeout.aborted ? "llm_timeout" : "llm_unavailable", elapsed());
      }
      // The server says 200 as soon as it starts, so a failure can come with it.
      const answer = status === 200 ? AnswerSchema.safeParse(value).data : undefined;
      if (answer) return { ...answer, latencyMs: elapsed() };
      const failure = FailureSchema.safeParse(value).data;
      if (!failure) throw status === 200 ? new LlmError("llm_bad_answer", elapsed()) : new LlmError("llm_rejected", elapsed(), { status });
      throw new LlmError(failure.error, elapsed(), { usage: failure.usage ?? NO_USAGE });
    },
  };
}
