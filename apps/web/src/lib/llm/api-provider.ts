// Calls a model in the OpenAI chat format, which most vendors and local servers
// offer, with small differences that VENDORS holds.
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, type ModelMessage } from "ai";
import { z } from "zod";
import {
  type LlmAnswer,
  LlmError,
  type LlmErrorCode,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmUsage,
  NO_USAGE,
} from "./types";

export const API_PROVIDERS = ["google", "openrouter", "cerebras", "groq", "sarvam", "openai", "server"] as const;
export type ApiProviderName = (typeof API_PROVIDERS)[number];
/** Some models always think, and refuse "none". Those need a low level. */
export const REASONING_LEVELS = ["none", "minimal", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];

/** Unless a request asks for more. Thinking counts toward this. */
const MAX_OUTPUT_TOKENS = 4_096;
const TIMEOUT_MS = 60_000;

interface Vendor {
  /** Null if the settings give it. */
  baseURL: string | null;
  /** The part of the request body that differs between vendors. */
  body: (reasoning: ReasoningLevel, maxTokens: number) => Record<string, unknown>;
  /** The most that the vendor accepts, if that is little. */
  maxOutputTokens?: number;
  /** Some local servers refuse JSON mode. The system prompt asks for JSON anyway. */
  noJsonMode?: boolean;
}

const VENDORS: Record<ApiProviderName, Vendor> = {
  google: {
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
    body: (reasoning, maxTokens) => ({ max_tokens: maxTokens, reasoning_effort: reasoning }),
  },
  openrouter: {
    baseURL: "https://openrouter.ai/api/v1",
    body: (reasoning, maxTokens) => ({
      max_tokens: maxTokens,
      reasoning: { effort: reasoning, exclude: true },
    }),
  },
  cerebras: {
    baseURL: "https://api.cerebras.ai/v1",
    body: (reasoning, maxTokens) => ({
      max_completion_tokens: maxTokens,
      reasoning_effort: reasoning,
    }),
  },
  groq: {
    baseURL: "https://api.groq.com/openai/v1",
    body: (reasoning, maxTokens) => ({
      max_completion_tokens: maxTokens,
      reasoning_effort: reasoning,
      // Otherwise the thoughts can end up inside the answer.
      include_reasoning: false,
    }),
  },
  sarvam: {
    baseURL: "https://api.sarvam.ai/v1",
    // What the smallest plan allows.
    maxOutputTokens: 4_096,
    body: (reasoning, maxTokens) => ({
      max_tokens: maxTokens,
      // Only null turns it off here. "none" is refused or ignored, and leaving
      // it out turns thinking on.
      reasoning_effort: reasoning === "none" ? null : reasoning,
    }),
  },
  openai: {
    baseURL: "https://api.openai.com/v1",
    body: (reasoning, maxTokens) => ({
      max_completion_tokens: maxTokens,
      reasoning_effort: reasoning,
    }),
  },
  server: {
    baseURL: null,
    noJsonMode: true,
    body: (_reasoning, maxTokens) => ({ max_tokens: maxTokens }),
  },
};

/** The pictures come before the text that names them. */
const toModelMessage = ({ role, content, images = [] }: LlmMessage): ModelMessage =>
  role === "user" && images.length > 0
    ? {
        role,
        content: [
          ...images.map(({ type, base64 }) => ({ type: "file" as const, mediaType: type, data: base64 })),
          { type: "text" as const, text: content },
        ],
      }
    : { role, content };

/** An answer in a code block, without the block. */
export const unfence = (text: string) => text.replace(/^\s*```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n?[ \t]*```\s*$/i, "$1");

const count = z.number().int().nonnegative().nullish().catch(null);
/** The SDK reports a missing count as zero, so this reads the vendor's own. */
const UsageSchema = z.object({
  prompt_tokens: count,
  completion_tokens: count,
  completion_tokens_details: z.object({ reasoning_tokens: count }).nullish().catch(null),
  /** US dollars. Only OpenRouter sends it. */
  cost: z.number().nonnegative().nullish().catch(null),
});

function readUsage(raw: unknown): LlmUsage {
  const usage = UsageSchema.safeParse(raw).data;
  if (!usage) return NO_USAGE;
  return {
    inputTokens: usage.prompt_tokens ?? null,
    outputTokens: usage.completion_tokens ?? null,
    thinkingTokens: usage.completion_tokens_details?.reasoning_tokens ?? null,
    costUsd: usage.cost ?? null,
  };
}

export function codeOf(status: number | undefined): LlmErrorCode {
  if (status === undefined || status >= 500) return "llm_unavailable";
  // The vendor answered, but not in the agreed format.
  if (status < 400) return "llm_bad_answer";
  return status === 429 || status === 402 ? "llm_limited" : "llm_rejected";
}

export interface ApiProviderOptions {
  provider: ApiProviderName;
  model: string;
  /** A local server may need none. */
  apiKey?: string | undefined;
  /** Only for "server". */
  baseURL?: string | undefined;
  reasoning: ReasoningLevel;
  /** Whether the model can see pictures. */
  vision?: boolean;
  /** Tests replace these. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export function createApiProvider({
  provider,
  model,
  apiKey,
  baseURL,
  reasoning,
  vision = false,
  fetch,
  timeoutMs = TIMEOUT_MS,
}: ApiProviderOptions): LlmProvider {
  const vendor = VENDORS[provider];
  const base = vendor.baseURL ?? baseURL?.replace(/\/+$/, "");
  if (!base) throw new Error("This provider needs a base URL");
  const chatFor = (maxTokens: number) => createOpenAICompatible({
    name: provider,
    baseURL: base,
    ...(apiKey ? { apiKey } : {}),
    // Runs last, so the SDK cannot drop or rename any of these.
    transformRequestBody: ({ model, messages }) => ({
      model,
      messages,
      stream: false,
      ...(vendor.noJsonMode ? {} : { response_format: { type: "json_object" } }),
      ...vendor.body(reasoning, Math.min(maxTokens, vendor.maxOutputTokens ?? maxTokens)),
    }),
    ...(fetch ? { fetch } : {}),
  })(model);

  return {
    name: provider,
    model,
    canSee: vision,
    async generate({ system, messages, signal, maxOutputTokens = MAX_OUTPUT_TOKENS, ...limits }: LlmRequest): Promise<LlmAnswer> {
      const start = performance.now();
      const elapsed = () => Math.round(performance.now() - start);
      const timeout = AbortSignal.timeout(limits.timeoutMs ?? timeoutMs);
      let result;
      try {
        result = await generateText({
          model: chatFor(maxOutputTokens),
          instructions: system,
          messages: messages.map(toModelMessage),
          abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          // A hidden retry could bill twice without a trace in telemetry.
          maxRetries: 0,
        });
      } catch (error) {
        if (signal?.aborted) throw new LlmError("llm_cancelled", elapsed());
        if (timeout.aborted) throw new LlmError("llm_timeout", elapsed());
        const status = APICallError.isInstance(error) ? error.statusCode : undefined;
        throw new LlmError(codeOf(status), elapsed(), { status: status ?? null });
      }
      const usage = readUsage(result.usage.raw);
      const { finishReason, text } = result;
      if (finishReason === "stop" && text.trim() !== "") {
        return { text: vendor.noJsonMode ? unfence(text) : text, usage, latencyMs: elapsed() };
      }
      const code =
        finishReason === "length"
          ? "llm_truncated"
          : finishReason === "content-filter"
            ? "llm_filtered"
            : "llm_bad_answer";
      throw new LlmError(code, elapsed(), { usage });
    },
  };
}
