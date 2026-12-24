// Development only. Sends prompts to workers/media-worker/dev/cli-server.ts,
// which runs the AI tool. This file cannot start a program itself.
import { z } from "zod";
import type { WebEnv } from "../env";
import { signedHeaders } from "../webhook";
import { LlmError, type LlmErrorCode, type LlmProvider, NO_USAGE } from "./types";

/** Longer than the server's own limit, which gives the better answer. */
const TIMEOUT_MS = 190_000;

const count = z.number().int().nonnegative().nullable();
const UsageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  thinkingTokens: count,
  costUsd: z.number().nonnegative().nullable(),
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
  { fetch: send = fetch, timeoutMs = TIMEOUT_MS, model = env.LLM_MODEL ?? "" }: { fetch?: typeof fetch; timeoutMs?: number; model?: string } = {},
): LlmProvider {
  if (env.NODE_ENV !== "development" || env.ALLOW_LOCAL_CLI_LLM !== "true") {
    throw new Error("The local AI tool is for development only");
  }
  return {
    name: "local-cli",
    model,
    canSee: true,
    async generate({ system, messages, signal, ...limits }) {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const timeout = AbortSignal.timeout(limits.timeoutMs ?? timeoutMs);
      const jobId = crypto.randomUUID();
      const body = Buffer.from(JSON.stringify({ jobId, model, system, messages }));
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
      if (status === 200) {
        const answer = AnswerSchema.safeParse(value).data;
        if (!answer) throw new LlmError("llm_bad_answer", elapsed());
        return { ...answer, latencyMs: elapsed() };
      }
      const failure = FailureSchema.safeParse(value).data;
      if (!failure) throw new LlmError("llm_rejected", elapsed(), { status });
      throw new LlmError(failure.error, elapsed(), { usage: failure.usage ?? NO_USAGE });
    },
  };
}
