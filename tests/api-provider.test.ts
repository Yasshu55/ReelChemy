import { describe, expect, it, vi } from "vitest";
import { fakeAuthSettings } from "../apps/web/tests/fixtures.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import {
  API_PROVIDERS,
  type ApiProviderName,
  createApiProvider,
  type ReasoningLevel,
} from "../apps/web/src/lib/llm/api-provider.ts";
import { getLlmProvider, LlmError } from "../apps/web/src/lib/llm/index.ts";
import { ANSWER, ANSWERS } from "./fixtures/llm.ts";

const KEY = "key-that-must-not-print";
const PROMPT = "prompt-that-must-not-print";
const request = {
  system: "Answer with JSON.",
  messages: [
    { role: "user" as const, content: PROMPT },
    { role: "assistant" as const, content: "{}" },
    { role: "user" as const, content: "Try again" },
  ],
};
type Answer = () => Response | Promise<Response>;

function setUp(
  answer: Answer,
  {
    provider = "sarvam" as ApiProviderName,
    model = "sarvam-105b",
    reasoning = "none" as ReasoningLevel,
    timeoutMs = 5_000,
  } = {},
) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const llm = createApiProvider({ provider, model, apiKey: KEY, reasoning, fetch, timeoutMs });
  return { fetch, llm };
}
const failure = async (promise: Promise<unknown>): Promise<LlmError> => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LlmError);
  return error as LlmError;
};
const chat = (choice: object, usage?: object) => () =>
  Response.json({ id: "1", choices: [{ index: 0, ...choice }], ...(usage && { usage }) });

describe("what each vendor receives", () => {
  const off = {
    google: { max_tokens: 4_096, reasoning_effort: "none" },
    openrouter: { max_tokens: 4_096, reasoning: { effort: "none", exclude: true } },
    cerebras: { max_completion_tokens: 4_096, reasoning_effort: "none" },
    groq: { max_completion_tokens: 4_096, reasoning_effort: "none", include_reasoning: false },
    // Sarvam's v1 needs a real null. "none" and a missing field both think.
    sarvam: { max_tokens: 4_096, reasoning_effort: null },
  };
  const urls = {
    google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
    cerebras: "https://api.cerebras.ai/v1/chat/completions",
    groq: "https://api.groq.com/openai/v1/chat/completions",
    sarvam: "https://api.sarvam.ai/v1/chat/completions",
  };

  it.each(API_PROVIDERS)("sends %s the exact request, with thinking off", async (provider) => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS[provider]), { provider, model: "a/b" });
    expect(llm).toMatchObject({ name: provider, model: "a/b" });
    const answer = await llm.generate(request);

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe(urls[provider]);
    expect(init?.method).toBe("POST");
    // toStrictEqual, so a field that is undefined or extra also fails.
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      model: "a/b",
      messages: [{ role: "system", content: request.system }, ...request.messages],
      stream: false,
      response_format: { type: "json_object" },
      ...off[provider],
    });
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect([...headers.keys()].sort()).toEqual(["authorization", "content-type", "user-agent"]);

    expect(answer.text).toBe(ANSWER);
    expect(answer.latencyMs).toBeGreaterThanOrEqual(0);
    expect(answer.usage).toEqual({
      inputTokens: 900,
      outputTokens: 40,
      // Unknown stays null. It is not counted as zero.
      thinkingTokens: provider === "openrouter" || provider === "cerebras" ? 0 : null,
      costUsd: provider === "openrouter" ? 0.00042 : null,
    });
  });

  it.each(API_PROVIDERS)("sends %s a low level for a model that always thinks", async (provider) => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS[provider]), {
      provider,
      reasoning: "low",
    });
    await llm.generate(request);
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as {
      reasoning_effort?: string;
      reasoning?: { effort: string };
    };
    expect(body.reasoning?.effort ?? body.reasoning_effort).toBe("low");
  });
});

describe("answers that cannot be used", () => {
  const usage = {
    prompt_tokens: 900,
    completion_tokens: 4_096,
    completion_tokens_details: { reasoning_tokens: 4_000 },
  };
  it.each([
    ["cut off", "llm_truncated", { message: { content: ANSWER }, finish_reason: "length" }],
    ["all thinking", "llm_truncated", { message: { content: null, reasoning_content: "hm" }, finish_reason: "length" }],
    ["filtered", "llm_filtered", { message: { content: "" }, finish_reason: "content_filter" }],
    ["empty", "llm_bad_answer", { message: { content: " " }, finish_reason: "stop" }],
    // Only the answer counts, never the thoughts.
    ["in the thoughts", "llm_bad_answer", { message: { content: null, reasoning_content: ANSWER }, finish_reason: "stop" }],
    ["without an ending", "llm_bad_answer", { message: { content: ANSWER }, finish_reason: null }],
  ])("refuses one that is %s, and keeps what it cost", async (_name, code, choice) => {
    const { fetch, llm } = setUp(chat(choice, usage));
    const error = await failure(llm.generate(request));
    expect(error.code).toBe(code);
    expect(error.usage).toEqual({
      inputTokens: 900,
      outputTokens: 4_096,
      thinkingTokens: 4_000,
      costUsd: null,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("accepts an answer without usage", async () => {
    const { llm } = setUp(chat({ message: { content: ANSWER }, finish_reason: "stop" }));
    expect((await llm.generate(request)).usage).toEqual({
      inputTokens: null,
      outputTokens: null,
      thinkingTokens: null,
      costUsd: null,
    });
  });
});

describe("failed calls", () => {
  it.each([
    [400, "llm_rejected"],
    [402, "llm_limited"],
    [403, "llm_rejected"],
    [404, "llm_rejected"],
    [429, "llm_limited"],
    [500, "llm_unavailable"],
    [503, "llm_unavailable"],
  ])("turns HTTP %i into %s, tries once and repeats nothing private", async (status, code) => {
    const echo = { error: { message: `bad key ${KEY} for ${PROMPT}`, code: "x" } };
    const { fetch, llm } = setUp(() => Response.json(echo, { status }));
    const error = await failure(llm.generate(request));
    expect(error).toMatchObject({ code, status });
    expect(fetch).toHaveBeenCalledOnce();
    const everything = [error.stack, String(error.cause), JSON.stringify(error)].join();
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(PROMPT);
  });

  it.each<[string, string, Answer]>([
    ["a lost connection", "llm_unavailable", () => Promise.reject(new TypeError("fetch failed"))],
    ["a web page", "llm_bad_answer", () => new Response("<html>")],
    ["another format", "llm_bad_answer", () => Response.json({ error: { message: "x" } })],
  ])("handles %s", async (_name, code, answer) => {
    const { fetch, llm } = setUp(answer);
    expect((await failure(llm.generate(request))).code).toBe(code);
    expect(fetch).toHaveBeenCalledOnce();
  });

  /** Fails as real fetch does when its signal aborts. */
  const hang = (when: "before" | "during") => (_url: unknown, init?: RequestInit) => {
    const aborted = new Promise<never>((_resolve, reject) =>
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)),
    );
    if (when === "before") return aborted;
    const body = new ReadableStream({
      start: (controller) => {
        controller.enqueue(new TextEncoder().encode('{"id":'));
        aborted.catch((reason: unknown) => controller.error(reason));
      },
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "application/json" } }));
  };
  const slow = (when: "before" | "during", timeoutMs: number) =>
    createApiProvider({
      provider: "sarvam",
      model: "sarvam-105b",
      apiKey: KEY,
      reasoning: "none",
      timeoutMs,
      fetch: hang(when) as typeof fetch,
    });

  it.each(["before", "during"] as const)("gives up on a call that hangs %s the answer", async (when) => {
    const error = await failure(slow(when, 60).generate(request));
    expect(error.code).toBe("llm_timeout");
    expect(error.latencyMs).toBeGreaterThanOrEqual(50);
    expect(error.latencyMs).toBeLessThan(2_000);
  });

  it("stops when the caller does", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);
    const error = await failure(slow("before", 5_000).generate({ ...request, signal: caller.signal }));
    expect(error.code).toBe("llm_cancelled");
  });
});

describe("model settings", () => {
  const base = {
    NODE_ENV: "development",
    APP_ORIGIN: "http://localhost:3000",
    ...fakeAuthSettings(),
    DATABASE_URL: "postgresql://app:pw@db.example.com/app",
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
    R2_BUCKET: "reelchemy-test",
  };
  const parse = (settings: Record<string, string>) => parseWebEnv({ ...base, ...settings });
  const names = {
    google: "GEMINI_API_KEY",
    openrouter: "OPENROUTER_API_KEY",
    cerebras: "CEREBRAS_API_KEY",
    groq: "GROQ_API_KEY",
    sarvam: "SARVAM_API_KEY",
  };

  it("runs without a model, even if the worker's Sarvam key is there", () => {
    expect(getLlmProvider(parse({}))).toBeNull();
    expect(getLlmProvider(parse({ SARVAM_API_KEY: KEY }))).toBeNull();
  });

  it.each(API_PROVIDERS)("needs a model and the right key for %s", (provider) => {
    const chosen = { LLM_PROVIDER: provider, LLM_MODEL: "sarvam-105b" };
    const key = { [names[provider]]: KEY };
    expect(() => parse({ LLM_PROVIDER: provider, ...key })).toThrow("LLM_MODEL: missing");
    const otherKeys = Object.fromEntries(
      Object.values(names).filter((name) => name !== names[provider]).map((name) => [name, KEY]),
    );
    expect(() => parse({ ...chosen, ...otherKeys })).toThrow(`${names[provider]}: missing`);
    expect(getLlmProvider(parse({ ...chosen, ...key }))).toMatchObject({
      name: provider,
      model: "sarvam-105b",
    });
  });

  it("refuses unknown values without repeating them", () => {
    const sarvam = { LLM_PROVIDER: "sarvam", SARVAM_API_KEY: KEY };
    expect(() => parse({ ...sarvam, LLM_MODEL: "glm5.3" })).toThrow("LLM_MODEL: must be sarvam-105b");
    expect(() => parse({ LLM_PROVIDER: "claude-cli" })).toThrow("LLM_PROVIDER: must be");
    expect(() => parse({ LLM_REASONING: "lots" })).toThrow("LLM_REASONING: must be");
    const spaced = () => parse({ GROQ_API_KEY: "secret with spaces" });
    expect(spaced).toThrow("GROQ_API_KEY: must be");
    expect(spaced).not.toThrow("secret with");
  });
});
