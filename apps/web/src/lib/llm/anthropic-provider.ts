// Calls Claude through Anthropic's Messages API with plain fetch.
import { z } from "zod";
import { codeOf, type ReasoningLevel, unfence } from "./api-provider";
import { type LlmAnswer, LlmError, type LlmMessage, type LlmProvider, type LlmRequest, type LlmUsage, NO_USAGE } from "./types";

const ENDPOINT = "https://api.anthropic.com/v1/messages";
/** Claude thinks within this limit, so a small one can leave no answer. */
const MIN_OUTPUT_TOKENS = 16_000;
const TIMEOUT_MS = 60_000;

/** Claude always thinks. Its lowest level stands for "none" too. */
const EFFORT: Record<ReasoningLevel, "low" | "medium" | "high"> = { none: "low", minimal: "low", low: "low", medium: "medium", high: "high" };

/** The pictures come before the text that names them. */
const toWire = ({ role, content, images = [] }: LlmMessage) => ({
  role,
  content:
    images.length > 0
      ? [
          ...images.map(({ type, base64 }) => ({ type: "image", source: { type: "base64", media_type: type, data: base64 } })),
          { type: "text", text: content },
        ]
      : content,
});

const count = z.number().int().nonnegative().nullish().catch(null);
const UsageSchema = z.object({
  input_tokens: count,
  output_tokens: count,
  cache_read_input_tokens: count,
  cache_creation_input_tokens: count,
});
const AnswerSchema = z.object({
  stop_reason: z.string().nullable(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  usage: UsageSchema.nullish().catch(null),
});

/** Cached input counts as input too. Anthropic does not send the price. */
function readUsage(usage: z.infer<typeof UsageSchema> | null | undefined): LlmUsage {
  if (!usage) return NO_USAGE;
  const { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: written } = usage;
  return {
    inputTokens: input == null ? null : input + (read ?? 0) + (written ?? 0),
    outputTokens: output ?? null,
    thinkingTokens: null,
    costUsd: null,
  };
}

export interface AnthropicProviderOptions {
  model: string;
  apiKey: string;
  reasoning: ReasoningLevel;
  vision?: boolean;
  /** Tests replace these. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createAnthropicProvider({
  model,
  apiKey,
  reasoning,
  vision = true,
  fetch: send,
  timeoutMs = TIMEOUT_MS,
}: AnthropicProviderOptions): LlmProvider {
  return {
    name: "anthropic",
    model,
    canSee: vision,
    async generate({ system, messages, signal, maxOutputTokens = 0, ...limits }: LlmRequest): Promise<LlmAnswer> {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const timeout = AbortSignal.timeout(limits.timeoutMs ?? timeoutMs);
      let status: number | undefined;
      let value: unknown;
      try {
        // Never a second try. It could bill twice without a trace in telemetry.
        const response = await (send ?? fetch)(ENDPOINT, {
          method: "POST",
          headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          // Current models refuse sampling settings and a `thinking` field for this.
          body: JSON.stringify({
            model,
            max_tokens: Math.max(MIN_OUTPUT_TOKENS, maxOutputTokens),
            system,
            messages: messages.map(toWire),
            output_config: { effort: EFFORT[reasoning] },
          }),
          // The key must not follow a redirect.
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        status = response.status;
        // The body of a failure is never read, because it can repeat the request.
        if (status === 200) value = await response.json();
      } catch {
        if (signal?.aborted) throw new LlmError("llm_cancelled", elapsed());
        if (timeout.aborted) throw new LlmError("llm_timeout", elapsed());
        throw new LlmError(codeOf(status), elapsed(), { status: status ?? null });
      }
      if (status !== 200) throw new LlmError(codeOf(status), elapsed(), { status });
      const answer = AnswerSchema.safeParse(value).data;
      if (!answer) throw new LlmError("llm_bad_answer", elapsed());
      const usage = readUsage(answer.usage);
      // Only the answer counts, never the thoughts.
      const text = answer.content.map((block) => (block.type === "text" ? (block.text ?? "") : "")).join("");
      if (answer.stop_reason === "end_turn" && text.trim() !== "") {
        // The editor's chat reads bare JSON only.
        return { text: unfence(text), usage, latencyMs: elapsed() };
      }
      const code =
        answer.stop_reason === "max_tokens" ? "llm_truncated" : answer.stop_reason === "refusal" ? "llm_filtered" : "llm_bad_answer";
      throw new LlmError(code, elapsed(), { usage });
    },
  };
}
