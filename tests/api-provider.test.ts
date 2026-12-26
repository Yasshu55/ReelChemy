import { describe, expect, it, vi } from "vitest";
import { fakeAuthSettings } from "../apps/web/tests/fixtures.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import {
  API_PROVIDERS,
  type ApiProviderName,
  createApiProvider,
} from "../apps/web/src/lib/llm/api-provider.ts";
import { NO_USAGE } from "../apps/web/src/lib/llm/types.ts";
import { REASONING_LEVELS, type ReasoningLevel } from "../apps/web/src/lib/llm/effort.ts";
import { CALLS, UNSTREAMED_TIME_MS, within } from "../apps/web/src/lib/llm/limits.ts";
import { getLlmProvider, listModels, LlmError } from "../apps/web/src/lib/llm/index.ts";
import { ANSWER, ANSWERS } from "./fixtures/llm.ts";

const KEY = "key-that-must-not-print";
const PROMPT = "prompt-that-must-not-print";
const request = {
  step: "plan" as const,
  maxOutputTokens: 32_000,
  timeoutMs: 5_000,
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
    provider = "openai" as ApiProviderName,
    model = "gpt-test",
    reasoning = "none" as ReasoningLevel,
  } = {},
) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const llm = createApiProvider({ provider, model, apiKey: KEY, reasoning, fetch });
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
    google: { max_tokens: 32_000, reasoning_effort: "none" },
    openai: { max_completion_tokens: 32_000, reasoning_effort: "none" },
  };
  const urls = {
    google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    openai: "https://api.openai.com/v1/chat/completions",
  };

  it.each(API_PROVIDERS)("sends %s the exact request, with thinking off", async (provider) => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS[provider]), { provider, model: "a/b" });
    expect(llm).toMatchObject({ name: provider, model: "a/b", effort: "none" });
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
      ...NO_USAGE,
      uncachedInputTokens: 900,
      outputTokens: 40,
      // Unknown stays null. It is not counted as zero.
      thinkingTokens: provider === "openai" ? 0 : null,
    });
  });

  it("sends pictures as data URLs, before the text", async () => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS.openai), { provider: "openai" });
    await llm.generate({
      ...request,
      messages: [
        {
          role: "user",
          content: PROMPT,
          images: [
            { type: "image/png", base64: "iVBORw0KGgo=" },
            { type: "image/jpeg", base64: "/9j/4AAQ" },
          ],
        },
        { role: "assistant", content: "{}" },
        { role: "user", content: "Try again" },
      ],
    });
    const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { messages: unknown };
    expect(body.messages).toStrictEqual([
      { role: "system", content: request.system },
      {
        role: "user",
        content: [
          { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } },
          { type: "image_url", image_url: { url: "data:image/jpeg;base64,/9j/4AAQ" } },
          { type: "text", text: PROMPT },
        ],
      },
      { role: "assistant", content: "{}" },
      { role: "user", content: "Try again" },
    ]);
  });

  it("can see only if told so", () => {
    expect(setUp(() => Response.json({})).llm.canSee).toBe(false);
    expect(createApiProvider({ provider: "google", model: "m", apiKey: KEY, reasoning: "none", vision: true }).canSee).toBe(true);
  });

  it.each(API_PROVIDERS)("sends %s the level as it was set", async (provider) => {
    for (const reasoning of REASONING_LEVELS) {
      const { fetch, llm } = setUp(() => Response.json(ANSWERS[provider]), { provider, reasoning });
      await llm.generate(request);
      const body = JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { reasoning_effort?: string };
      expect(body.reasoning_effort).toBe(reasoning);
    }
  });

  it("never asks for more than the model can write", async () => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS.openai), { model: "gpt-4o-mini" });
    await llm.generate(request);
    expect(JSON.parse(String(fetch.mock.calls[0]?.[1]?.body))).toMatchObject({ max_completion_tokens: 16_384 });
    expect(within("gpt-4o", 8_000)).toBe(8_000);
    expect(within("gemini-2.5-pro", 32_000)).toBe(32_000);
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
      ...NO_USAGE,
      uncachedInputTokens: 900,
      outputTokens: 4_096,
      thinkingTokens: 4_000,
    });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("tells cached input from the rest, if the vendor names it", async () => {
    const usageOf = async (details: object) => {
      const { llm } = setUp(chat({ message: { content: ANSWER }, finish_reason: "stop" }, { prompt_tokens: 900, completion_tokens: 40, prompt_tokens_details: details }));
      return (await llm.generate(request)).usage;
    };
    const known = { ...NO_USAGE, outputTokens: 40 };
    expect(await usageOf({ cached_tokens: 700 })).toEqual({ ...known, uncachedInputTokens: 200, cacheReadTokens: 700 });
    expect(await usageOf({ cached_tokens: 0 })).toEqual({ ...known, uncachedInputTokens: 900, cacheReadTokens: 0 });
    // Newer models of OpenAI charge for writing too.
    expect(await usageOf({ cached_tokens: 700, cache_write_tokens: 150 })).toEqual({ ...known, uncachedInputTokens: 50, cacheReadTokens: 700, cacheWriteTokens: 150 });
  });

  it("puts the style after the rest, so that the start stays the same", async () => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS.openai));
    await llm.generate({ ...request, style: "# Paper" });
    expect((JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as { messages: object[] }).messages[0]).toEqual({ role: "system", content: `${request.system}\n\n# Paper` });
  });

  it("accepts an answer without usage", async () => {
    const { llm } = setUp(chat({ message: { content: ANSWER }, finish_reason: "stop" }));
    expect((await llm.generate(request)).usage).toEqual({
      ...NO_USAGE,
      uncachedInputTokens: null,
      outputTokens: null,
      thinkingTokens: null,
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
  const slow = (when: "before" | "during", timeoutMs: number, signal?: AbortSignal) =>
    createApiProvider({
      provider: "openai",
      model: "gpt-test",
      apiKey: KEY,
      reasoning: "none",
      fetch: hang(when) as typeof fetch,
    }).generate({ ...request, timeoutMs, ...(signal ? { signal } : {}) });

  it.each(["before", "during"] as const)("gives up on a call that hangs %s the answer", async (when) => {
    const error = await failure(slow(when, 60));
    expect(error.code).toBe("llm_timeout");
    expect(error.latencyMs).toBeGreaterThanOrEqual(50);
    expect(error.latencyMs).toBeLessThan(2_000);
  });

  it("ends an answer in one piece before Node.js gives up on it", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const { llm } = setUp(() => Response.json(ANSWERS.openai));
    await llm.generate({ ...request, ...CALLS.plan });
    expect(timeout.mock.calls).toEqual([[UNSTREAMED_TIME_MS]]);
    expect(UNSTREAMED_TIME_MS).toBeLessThan(300_000);
    timeout.mockRestore();
  });

  it("stops when the caller does", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);
    const error = await failure(slow("before", 5_000, caller.signal));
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
    anthropic: "ANTHROPIC_API_KEY",
    openai: "OPENAI_API_KEY",
    google: "GEMINI_API_KEY",
  };
  const KEYED = Object.keys(names) as (keyof typeof names)[];

  it("runs without a model, even if the worker's Sarvam key is there", () => {
    expect(getLlmProvider(parse({}))).toBeNull();
    expect(getLlmProvider(parse({ SARVAM_API_KEY: KEY }))).toBeNull();
  });

  it.each(["openai", "google"] as const)("needs a model for %s", (provider) => {
    expect(() => parse({ LLM_PROVIDER: provider, [names[provider]]: KEY })).toThrow("LLM_MODEL: missing");
  });

  it("offers Sonnet, then Opus, for Claude without a model", () => {
    const both = [
      { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
      { id: "claude-opus-5-6", name: "Claude Opus 5.6" },
    ];
    for (const settings of [
      { LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY },
      { LLM_PROVIDER: "local-cli", ALLOW_LOCAL_CLI_LLM: "true" },
    ]) {
      const env = parse(settings);
      expect(listModels(env)).toEqual(both);
      expect(getLlmProvider(env)).toMatchObject({ name: settings.LLM_PROVIDER, model: "claude-sonnet-5-6", canSee: true });
      expect(getLlmProvider(env, "claude-opus-5-6")).toMatchObject({ model: "claude-opus-5-6" });
      expect(getLlmProvider(parse({ ...settings, LLM_VISION: "false" }), "claude-opus-5-6")?.canSee).toBe(false);
      // A named model is the only one.
      expect(listModels(parse({ ...settings, LLM_MODEL: "claude-opus-5-6" }))).toEqual([both[1]]);
    }
  });

  it.each(["cerebras", "groq", "sarvam", "openrouter", "server"])("no longer knows %s", (provider) => {
    const model = { LLM_PROVIDER: provider, LLM_MODEL: "sarvam-105b", SARVAM_API_KEY: KEY };
    expect(() => parse(model)).toThrow("LLM_PROVIDER: must be anthropic, openai, google or local-cli");
    // SARVAM_API_KEY belongs to the worker, for speech.
    expect(parse({ SARVAM_API_KEY: KEY })).not.toHaveProperty("SARVAM_API_KEY");
  });

  it.each(KEYED)("needs the right key for %s", (provider) => {
    const chosen = { LLM_PROVIDER: provider, LLM_MODEL: "m-1" };
    const key = { [names[provider]]: KEY };
    const otherKeys = Object.fromEntries(
      Object.values(names).filter((name) => name !== names[provider]).map((name) => [name, KEY]),
    );
    expect(() => parse({ ...chosen, ...otherKeys })).toThrow(`${names[provider]}: missing`);
    expect(getLlmProvider(parse({ ...chosen, ...key }))).toMatchObject({
      name: provider,
      model: "m-1",
    });
  });

  it("refuses unknown values without repeating them", () => {
    const openai = { LLM_PROVIDER: "openai", OPENAI_API_KEY: KEY };
    expect(() => parse({ ...openai, LLM_MODEL: "hidden model" })).toThrow("LLM_MODEL: must be a model name");
    expect(() => parse({ ...openai, LLM_MODEL: "hidden model" })).not.toThrow("hidden model");
    expect(() => parse({ LLM_PROVIDER: "claude-cli" })).toThrow("LLM_PROVIDER: must be");
    expect(() => parse({ LLM_REASONING: "lots" })).toThrow("LLM_REASONING: must be");
    const spaced = () => parse({ OPENAI_API_KEY: "secret with spaces" });
    expect(spaced).toThrow("OPENAI_API_KEY: must be");
    expect(spaced).not.toThrow("secret with");
    expect(() => parse({ LLM_VISION: "yes" })).toThrow("LLM_VISION: must be true or false");
  });

  it("thinks with high effort unless told otherwise, and never with max by itself", () => {
    const claude = { LLM_PROVIDER: "anthropic", ANTHROPIC_API_KEY: KEY };
    for (const id of ["claude-sonnet-5-6", "claude-opus-5-6"]) expect(getLlmProvider(parse(claude), id)).toMatchObject({ model: id, effort: "high" });
    expect(getLlmProvider(parse({ LLM_PROVIDER: "local-cli", ALLOW_LOCAL_CLI_LLM: "true" }))?.effort).toBe("high");
    expect(getLlmProvider(parse({ LLM_PROVIDER: "openai", LLM_MODEL: "m", OPENAI_API_KEY: KEY }))?.effort).toBe("high");
    for (const level of ["low", "medium", "high", "xhigh", "max"]) {
      expect(getLlmProvider(parse({ ...claude, LLM_REASONING: level }))?.effort).toBe(level);
    }
  });

  it("refuses a level that the vendor does not have", () => {
    for (const [provider, level] of [["anthropic", "none"], ["anthropic", "minimal"], ["local-cli", "none"], ["google", "max"]] as const) {
      const keys = { ANTHROPIC_API_KEY: KEY, GEMINI_API_KEY: KEY, ALLOW_LOCAL_CLI_LLM: "true" };
      expect(() => parse({ ...keys, LLM_PROVIDER: provider, LLM_MODEL: "m", LLM_REASONING: level })).toThrow("LLM_REASONING: must be one of ");
      const LLM_MODELS = JSON.stringify([{ id: "a", name: "A", provider, model: "m", reasoning: level }]);
      expect(() => parse({ ...keys, LLM_MODELS })).toThrow("LLM_MODELS: entry 1 reasoning: must be one of ");
    }
  });

  it("says who can see", () => {
    const openai = { LLM_PROVIDER: "openai", LLM_MODEL: "m", OPENAI_API_KEY: KEY };
    expect(getLlmProvider(parse(openai))?.canSee).toBe(false);
    expect(getLlmProvider(parse({ ...openai, LLM_VISION: "true" }))?.canSee).toBe(true);
    const claude = { LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-sonnet-5-6", ANTHROPIC_API_KEY: KEY };
    expect(getLlmProvider(parse(claude))?.canSee).toBe(true);
    expect(getLlmProvider(parse({ ...claude, LLM_VISION: "false" }))?.canSee).toBe(false);
  });

  it("lists one model for a hosted provider", () => {
    expect(listModels(parse({}))).toEqual([]);
    const env = parse({ LLM_PROVIDER: "openai", LLM_MODEL: "m-1", OPENAI_API_KEY: KEY });
    expect(listModels(env)).toEqual([{ id: "m-1", name: "m-1" }]);
  });

  const entries = [
    { id: "fast", name: "Fast one", provider: "openai", model: "m-1" },
    { id: "claude", name: "Claude Sonnet", provider: "anthropic", model: "claude-sonnet-5-6", reasoning: "medium" },
    { id: "gemini", name: "Gemini", provider: "google", model: "gemini-test", vision: true },
  ];
  const several = {
    LLM_MODELS: JSON.stringify(entries),
    OPENAI_API_KEY: KEY,
    ANTHROPIC_API_KEY: KEY,
    GEMINI_API_KEY: KEY,
  };

  it("offers the models of LLM_MODELS, and the first by default", () => {
    // It wins over the single model, which is then not checked.
    const env = parse({ ...several, LLM_PROVIDER: "local-cli", LLM_MODEL: "other" });
    expect(listModels(env)).toEqual(entries.map(({ id, name }) => ({ id, name })));
    expect(getLlmProvider(env)).toMatchObject({ name: "openai", model: "m-1", canSee: false });
    expect(getLlmProvider(env, "claude")).toMatchObject({ name: "anthropic", model: "claude-sonnet-5-6", canSee: true });
    expect(getLlmProvider(env, "gemini")).toMatchObject({ name: "google", model: "gemini-test", canSee: true });
    // A model that was taken away, as a run of long ago can name.
    expect(getLlmProvider(env, "sonnet")).toMatchObject({ name: "openai", model: "m-1" });
  });

  const list = (...changes: object[]) => ({ ...several, LLM_MODELS: JSON.stringify(changes.map((change) => ({ ...entries[0], ...change }))) });
  const HIDDEN = "hidden value";

  it.each<[string, string]>([
    [`${HIDDEN} [`, "must be a JSON list"],
    [JSON.stringify({ id: HIDDEN }), "must be a JSON list of 1 to 12 models"],
    ["[]", "must be a JSON list of 1 to 12 models"],
    [list(...Array.from({ length: 13 }, (_, n) => ({ id: `m${n}` }))).LLM_MODELS, "must be a JSON list of 1 to 12 models"],
    [list({}, {}).LLM_MODELS, "needs a different id for each model"],
    [list({ id: HIDDEN }).LLM_MODELS, "entry 1 id must be 1 to 40"],
    [list({}, { id: "b", name: HIDDEN.repeat(9) }).LLM_MODELS, "entry 2 name must be 1 to 60"],
    [list({ provider: HIDDEN }).LLM_MODELS, "entry 1 provider must be anthropic"],
    [list({ model: HIDDEN }).LLM_MODELS, "entry 1 model must be a model name"],
    [list({ vision: HIDDEN }).LLM_MODELS, "entry 1 vision must be true or false"],
    [list({ reasoning: HIDDEN }).LLM_MODELS, "entry 1 reasoning must be none"],
    [list({ [HIDDEN]: HIDDEN }).LLM_MODELS, "entry 1 must be an object with only"],
    [JSON.stringify([HIDDEN]), "entry 1 must be an object with only"],
    [list({ provider: "sarvam", model: "sarvam-105b" }).LLM_MODELS, "entry 1 provider must be anthropic"],
    [list({ provider: "local-cli" }).LLM_MODELS, "entry 1 provider: local-cli needs ALLOW_LOCAL_CLI_LLM=true"],
  ])("refuses a bad list and repeats none of it (%#)", (text, rule) => {
    const bad = () => parse({ ...several, LLM_MODELS: text });
    expect(bad).toThrow(`LLM_MODELS: ${rule}`);
    expect(bad).not.toThrow(HIDDEN);
    expect(bad).not.toThrow("sarvam-105b");
  });

  it("needs what each entry needs", () => {
    const { OPENAI_API_KEY: _o, GEMINI_API_KEY: _g, ...rest } = several;
    expect(() => parse(rest)).toThrow("OPENAI_API_KEY: missing");
    expect(() => parse(rest)).toThrow("GEMINI_API_KEY: missing");
  });
});
