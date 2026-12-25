import { describe, expect, it, vi } from "vitest";
import { fakeAuthSettings } from "../apps/web/tests/fixtures.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import {
  API_PROVIDERS,
  type ApiProviderName,
  createApiProvider,
  type ReasoningLevel,
} from "../apps/web/src/lib/llm/api-provider.ts";
import { getLlmProvider, listModels, LlmError } from "../apps/web/src/lib/llm/index.ts";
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
/** Only "server" reads it. The others keep their own address. */
const SERVER = "http://localhost:11434/v1/";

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
  const llm = createApiProvider({ provider, model, apiKey: KEY, baseURL: SERVER, reasoning, fetch, timeoutMs });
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
    openai: { max_completion_tokens: 4_096, reasoning_effort: "none" },
    // No reasoning field. A local server does not know it.
    server: { max_tokens: 4_096 },
  };
  const urls = {
    google: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
    cerebras: "https://api.cerebras.ai/v1/chat/completions",
    groq: "https://api.groq.com/openai/v1/chat/completions",
    sarvam: "https://api.sarvam.ai/v1/chat/completions",
    openai: "https://api.openai.com/v1/chat/completions",
    server: "http://localhost:11434/v1/chat/completions",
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
      // Some local servers refuse JSON mode.
      ...(provider === "server" ? {} : { response_format: { type: "json_object" } }),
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
      thinkingTokens: ["openrouter", "cerebras", "openai"].includes(provider) ? 0 : null,
      costUsd: provider === "openrouter" ? 0.00042 : null,
    });
  });

  it("sends pictures as data URLs, before the text", async () => {
    const { fetch, llm } = setUp(() => Response.json(ANSWERS.openai), { provider: "openai" });
    await llm.generate({
      system: request.system,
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

  it("can see only if told so, and needs no key or a base URL where it has its own", () => {
    expect(setUp(() => Response.json({})).llm.canSee).toBe(false);
    const options = { provider: "server", model: "m", reasoning: "none" } as const;
    expect(createApiProvider({ ...options, baseURL: SERVER, vision: true }).canSee).toBe(true);
    expect(() => createApiProvider(options)).toThrow("base URL");
  });

  it("calls a server without a key, and takes its answer out of a code block", async () => {
    const answer = chat({ message: { content: "```json\n" + ANSWER + "\n```" }, finish_reason: "stop" });
    const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
    const llm = createApiProvider({ provider: "server", model: "m", baseURL: SERVER, reasoning: "none", fetch });
    expect((await llm.generate(request)).text).toBe(ANSWER);
    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has("authorization")).toBe(false);
  });

  // A server gets no level.
  it.each(API_PROVIDERS.filter((provider) => provider !== "server"))("sends %s a low level for a model that always thinks", async (provider) => {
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
    openai: "OPENAI_API_KEY",
    anthropic: "ANTHROPIC_API_KEY",
  };
  const KEYED = Object.keys(names) as (keyof typeof names)[];

  it("runs without a model, even if the worker's Sarvam key is there", () => {
    expect(getLlmProvider(parse({}))).toBeNull();
    expect(getLlmProvider(parse({ SARVAM_API_KEY: KEY }))).toBeNull();
  });

  it.each(KEYED)("needs a model and the right key for %s", (provider) => {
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
    expect(() => parse({ LLM_VISION: "yes" })).toThrow("LLM_VISION: must be true or false");
  });

  it("says who can see", () => {
    const openai = { LLM_PROVIDER: "openai", LLM_MODEL: "m", OPENAI_API_KEY: KEY };
    expect(getLlmProvider(parse(openai))?.canSee).toBe(false);
    expect(getLlmProvider(parse({ ...openai, LLM_VISION: "true" }))?.canSee).toBe(true);
    const claude = { LLM_PROVIDER: "anthropic", LLM_MODEL: "claude-sonnet-5-6", ANTHROPIC_API_KEY: KEY };
    expect(getLlmProvider(parse(claude))?.canSee).toBe(true);
    expect(getLlmProvider(parse({ ...claude, LLM_VISION: "false" }))?.canSee).toBe(false);
  });

  it("takes a server by its URL, with plain http only on this computer", () => {
    const server = { LLM_PROVIDER: "server", LLM_MODEL: "llama3.2" };
    expect(() => parse(server)).toThrow("LLM_SERVER_URL: missing");
    for (const url of ["http://localhost:11434/v1", "http://127.0.0.1:1234/v1", "https://models.example.com/v1"]) {
      expect(getLlmProvider(parse({ ...server, LLM_SERVER_URL: url }))).toMatchObject({ name: "server", model: "llama3.2" });
    }
    expect(getLlmProvider(parse({ ...server, LLM_SERVER_URL: "http://localhost:1/v1", LLM_SERVER_KEY: "ollama" }))).not.toBeNull();
    expect(() => parse({ ...server, LLM_SERVER_URL: "http://192.168.1.5:11434/v1" })).toThrow("LLM_SERVER_URL: must use https");
    const production = { APP_ORIGIN: "https://app.example.com", WORKER_ORIGIN: "https://worker.example.com", NODE_ENV: "production" };
    expect(() => parse({ ...production, ...server, LLM_SERVER_URL: "http://localhost:11434/v1" })).toThrow("LLM_SERVER_URL: must use https");
    for (const url of ["localhost:11434", "file:///models", "https://user:hidden-word@models.example.com/v1", "https://a.example.com/v1?key=hidden-word"]) {
      const bad = () => parse({ ...server, LLM_SERVER_URL: url });
      expect(bad, url).toThrow("LLM_SERVER_URL: must be a base URL");
      expect(bad, url).not.toThrow("hidden-word");
    }
  });

  it("lists one model for a hosted provider", () => {
    expect(listModels(parse({}))).toEqual([]);
    const env = parse({ LLM_PROVIDER: "groq", LLM_MODEL: "m-1", GROQ_API_KEY: KEY });
    expect(listModels(env)).toEqual([{ id: "m-1", name: "m-1" }]);
  });

  const entries = [
    { id: "fast", name: "Fast one", provider: "groq", model: "m-1" },
    { id: "claude", name: "Claude Sonnet", provider: "anthropic", model: "claude-sonnet-5-6", reasoning: "medium" },
    { id: "home", name: "At home", provider: "server", model: "llama3.2", vision: true },
  ];
  const several = {
    LLM_MODELS: JSON.stringify(entries),
    GROQ_API_KEY: KEY,
    ANTHROPIC_API_KEY: KEY,
    LLM_SERVER_URL: "http://localhost:11434/v1",
  };

  it("offers the models of LLM_MODELS, and the first by default", () => {
    // It wins over the single model, which is then not checked.
    const env = parse({ ...several, LLM_PROVIDER: "google", LLM_MODEL: "other" });
    expect(listModels(env)).toEqual(entries.map(({ id, name }) => ({ id, name })));
    expect(getLlmProvider(env)).toMatchObject({ name: "groq", model: "m-1", canSee: false });
    expect(getLlmProvider(env, "claude")).toMatchObject({ name: "anthropic", model: "claude-sonnet-5-6", canSee: true });
    expect(getLlmProvider(env, "home")).toMatchObject({ name: "server", model: "llama3.2", canSee: true });
    // A model that was taken away, as a run of long ago can name.
    expect(getLlmProvider(env, "sonnet")).toMatchObject({ name: "groq", model: "m-1" });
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
    [list({ provider: HIDDEN }).LLM_MODELS, "entry 1 provider must be google"],
    [list({ model: HIDDEN }).LLM_MODELS, "entry 1 model must be a model name"],
    [list({ vision: HIDDEN }).LLM_MODELS, "entry 1 vision must be true or false"],
    [list({ reasoning: HIDDEN }).LLM_MODELS, "entry 1 reasoning must be none"],
    [list({ [HIDDEN]: HIDDEN }).LLM_MODELS, "entry 1 must be an object with only"],
    [JSON.stringify([HIDDEN]), "entry 1 must be an object with only"],
    [list({ provider: "sarvam", model: "glm5.3" }).LLM_MODELS, "entry 1 model: must be sarvam-105b for Sarvam"],
    [list({ provider: "local-cli" }).LLM_MODELS, "entry 1 provider: local-cli needs ALLOW_LOCAL_CLI_LLM=true"],
  ])("refuses a bad list and repeats none of it (%#)", (text, rule) => {
    const bad = () => parse({ ...several, SARVAM_API_KEY: KEY, LLM_MODELS: text });
    expect(bad).toThrow(`LLM_MODELS: ${rule}`);
    expect(bad).not.toThrow(HIDDEN);
    expect(bad).not.toThrow("glm5.3");
  });

  it("needs what each entry needs", () => {
    const { GROQ_API_KEY: _g, LLM_SERVER_URL: _u, ...rest } = several;
    expect(() => parse(rest)).toThrow("GROQ_API_KEY: missing");
    expect(() => parse(rest)).toThrow("LLM_SERVER_URL: missing");
  });
});
