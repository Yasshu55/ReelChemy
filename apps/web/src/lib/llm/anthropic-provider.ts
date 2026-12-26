// Calls Claude through Anthropic's Messages API with plain fetch. The answer
// comes as a stream, so a long one cannot time out on the way.
import { z } from "zod";
import { codeOf, unfence } from "./api-provider";
import { claudeEffort, type ReasoningLevel } from "./effort";
import { type LlmAnswer, LlmError, type LlmErrorCode, type LlmMessage, type LlmProvider, type LlmRequest, type LlmUsage, NO_USAGE } from "./types";

const ENDPOINT = "https://api.anthropic.com/v1/messages";

/**
 * Each part of the system prompt is cached for 5 minutes. That is two of the
 * four marks that Anthropic allows, and more would only cost: what follows is
 * different in every call. A part that is too short is not cached, without harm.
 */
const toBlocks = ({ system, style }: LlmRequest) =>
  [system, ...(style ? [style] : [])].map((text) => ({ type: "text", text, cache_control: { type: "ephemeral" } }));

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
  cache_creation: z.object({ ephemeral_1h_input_tokens: count }).nullish().catch(null),
  output_tokens_details: z.object({ thinking_tokens: count }).nullish().catch(null),
});
type RawUsage = z.infer<typeof UsageSchema>;

/** The events that matter here. All others, such as "ping", are left out. */
const EVENTS = {
  message_start: z.object({ type: z.literal("message_start"), message: z.object({ usage: UsageSchema.nullish().catch(null) }) }),
  content_block_start: z.object({ type: z.literal("content_block_start"), content_block: z.object({ type: z.string(), text: z.string().optional() }) }),
  content_block_delta: z.object({ type: z.literal("content_block_delta"), delta: z.object({ type: z.string(), text: z.string().optional() }) }),
  message_delta: z.object({
    type: z.literal("message_delta"),
    delta: z.object({ stop_reason: z.string().nullable() }),
    usage: UsageSchema.nullish().catch(null),
  }),
  message_stop: z.object({ type: z.literal("message_stop") }),
  error: z.object({ type: z.literal("error"), error: z.object({ type: z.string() }).catch({ type: "unknown" }) }),
};
type StreamEvent = z.infer<(typeof EVENTS)[keyof typeof EVENTS]>;

class BadStream extends Error {}

/** Null for an event that does not matter. */
function readEvent(data: string): StreamEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    throw new BadStream();
  }
  const type = z.object({ type: z.string() }).safeParse(value).data?.type;
  if (type === undefined) throw new BadStream();
  if (!Object.hasOwn(EVENTS, type)) return null;
  const event = EVENTS[type as keyof typeof EVENTS].safeParse(value);
  if (!event.success) throw new BadStream();
  return event.data;
}

/** Server-sent events: lines of "data:", and an empty line after each event. */
async function* readStream(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      // An event without its empty line was cut off, so it does not count.
      if (done) return;
      const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines.map((one) => one.replace(/\r$/, ""))) {
        if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        if (line !== "" || data.length === 0) continue;
        const event = readEvent(data.join("\n"));
        data = [];
        if (event) yield event;
      }
    }
  } finally {
    // Ends the call if the answer is of no use any more.
    await reader.cancel().catch(() => undefined);
  }
}

/** What Anthropic reports in the middle of an answer, after it said 200. */
const STREAM_ERRORS: Record<string, LlmErrorCode> = {
  rate_limit_error: "llm_limited",
  billing_error: "llm_limited",
  invalid_request_error: "llm_rejected",
  authentication_error: "llm_rejected",
  permission_error: "llm_rejected",
  not_found_error: "llm_rejected",
  request_too_large: "llm_rejected",
};
const STOPS: Record<string, LlmErrorCode> = {
  max_tokens: "llm_truncated",
  model_context_window_exceeded: "llm_truncated",
  refusal: "llm_filtered",
};

/** Counts arrive at the start and at the end. The later one is the total. */
const merge = (known: RawUsage, more: RawUsage | null | undefined): RawUsage =>
  more ? { ...known, ...Object.fromEntries(Object.entries(more).filter(([, value]) => value != null)) } : known;

/** Anthropic counts cached input apart, and does not send the price. */
function readUsage(usage: RawUsage): LlmUsage {
  const { input_tokens: input, output_tokens: output, cache_read_input_tokens: read, cache_creation_input_tokens: written } = usage;
  const hour = usage.cache_creation?.ephemeral_1h_input_tokens ?? null;
  return {
    uncachedInputTokens: input ?? null,
    cacheWriteTokens: written == null ? null : Math.max(0, written - (hour ?? 0)),
    cacheWriteHourTokens: hour,
    cacheReadTokens: read ?? null,
    outputTokens: output ?? null,
    thinkingTokens: usage.output_tokens_details?.thinking_tokens ?? null,
    reportedCostUsd: null,
  };
}

export interface AnthropicProviderOptions {
  model: string;
  apiKey: string;
  reasoning: ReasoningLevel;
  vision?: boolean;
  /** Tests replace this. */
  fetch?: typeof fetch;
}

export function createAnthropicProvider({ model, apiKey, reasoning, vision = true, fetch: send }: AnthropicProviderOptions): LlmProvider {
  const effort = claudeEffort(reasoning);
  return {
    name: "anthropic",
    model,
    effort,
    canSee: vision,
    async generate(request: LlmRequest): Promise<LlmAnswer> {
      const { messages, signal, maxOutputTokens, timeoutMs } = request;
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const timeout = AbortSignal.timeout(timeoutMs);
      let status: number | undefined;
      let usage: LlmUsage = NO_USAGE;
      let raw: RawUsage = {};
      let hasStarted = false;
      let isComplete = false;
      let stop: string | null = null;
      let text = "";
      try {
        // Never a second try. It could bill twice without a trace in telemetry.
        const response = await (send ?? fetch)(ENDPOINT, {
          method: "POST",
          headers: { "x-api-key": apiKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          // Current models refuse sampling settings, and need no `thinking` field.
          body: JSON.stringify({
            model,
            max_tokens: maxOutputTokens,
            stream: true,
            system: toBlocks(request),
            messages: messages.map(toWire),
            output_config: { effort },
          }),
          // The key must not follow a redirect.
          redirect: "manual",
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        });
        status = response.status;
        // The body of a failure is never read, because it can repeat the request.
        if (status !== 200 || !response.body) {
          await response.body?.cancel();
          throw new LlmError(codeOf(status), elapsed(), { status });
        }
        for await (const event of readStream(response.body)) {
          if (event.type === "message_start") {
            hasStarted = true;
            // The output that is named here is only the beginning.
            raw = { ...event.message.usage, output_tokens: null, output_tokens_details: null };
            usage = readUsage(raw);
          } else if (event.type === "content_block_start") {
            // Only the answer counts, never the thoughts.
            if (event.content_block.type === "text") text += event.content_block.text ?? "";
          } else if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") text += event.delta.text ?? "";
          } else if (event.type === "message_delta") {
            stop = event.delta.stop_reason;
            raw = merge(raw, event.usage);
            usage = readUsage(raw);
          } else if (event.type === "error") {
            throw new LlmError(STREAM_ERRORS[event.error.type] ?? "llm_unavailable", elapsed(), { usage });
          } else {
            isComplete = true;
            break;
          }
        }
      } catch (error) {
        if (error instanceof LlmError) throw error;
        if (signal?.aborted) throw new LlmError("llm_cancelled", elapsed(), { usage });
        if (timeout.aborted) throw new LlmError("llm_timeout", elapsed(), { usage });
        // The connection ended in the middle, or before it answered.
        throw new LlmError(error instanceof BadStream ? "llm_bad_answer" : "llm_unavailable", elapsed(), { usage });
      }
      // The end is missing, so this is no answer, however good it looks.
      if (!isComplete) throw new LlmError(hasStarted ? "llm_unavailable" : "llm_bad_answer", elapsed(), { usage });
      // The editor's chat reads bare JSON only.
      if (stop === "end_turn" && text.trim() !== "") return { text: unfence(text), usage, latencyMs: elapsed() };
      throw new LlmError(STOPS[stop ?? ""] ?? "llm_bad_answer", elapsed(), { usage });
    },
  };
}
