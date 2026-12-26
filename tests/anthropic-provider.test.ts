import { describe, expect, it, vi } from "vitest";
import { createAnthropicProvider } from "../apps/web/src/lib/llm/anthropic-provider.ts";
import { NO_USAGE } from "../apps/web/src/lib/llm/types.ts";
import { CLAUDE_EFFORTS, type ReasoningLevel } from "../apps/web/src/lib/llm/effort.ts";
import { LlmError } from "../apps/web/src/lib/llm/index.ts";
import { ANSWER, claudeEvents, claudeStream } from "./fixtures/llm.ts";

const KEY = "key-that-must-not-print";
const PROMPT = "prompt-that-must-not-print";
/** Of an answer in fixtures/llm.ts. */
const USAGE = { ...NO_USAGE, uncachedInputTokens: 600, cacheWriteTokens: 100, cacheReadTokens: 200 };
const request = {
  step: "chat" as const,
  maxOutputTokens: 16_000,
  timeoutMs: 5_000,
  system: "Answer with JSON.",
  messages: [
    { role: "user" as const, content: PROMPT },
    { role: "assistant" as const, content: "{}" },
    { role: "user" as const, content: "Try again" },
  ],
};
type Answer = () => Response | Promise<Response>;

function setUp(answer: Answer, { reasoning = "high" as ReasoningLevel } = {}) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const llm = createAnthropicProvider({ model: "claude-sonnet-5-6", apiKey: KEY, reasoning, fetch });
  return { fetch, llm };
}
const sent = (fetch: ReturnType<typeof setUp>["fetch"], call = 0) => JSON.parse(String(fetch.mock.calls[call]?.[1]?.body)) as Record<string, unknown>;
const good = () => claudeStream(claudeEvents());
const answered = (...changes: Parameters<typeof claudeEvents>) => () => claudeStream(claudeEvents(...changes));
const failure = async (promise: Promise<unknown>): Promise<LlmError> => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(LlmError);
  return error as LlmError;
};

describe("what Claude receives", () => {
  it("is the exact request", async () => {
    const { fetch, llm } = setUp(good);
    expect(llm).toMatchObject({ name: "anthropic", model: "claude-sonnet-5-6", canSee: true });
    const answer = await llm.generate(request);

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://api.anthropic.com/v1/messages");
    expect(init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(init?.headers).toStrictEqual({ "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" });
    // toStrictEqual, so no sampling setting or `thinking` can slip in.
    expect(sent(fetch)).toStrictEqual({
      model: "claude-sonnet-5-6",
      max_tokens: 16_000,
      stream: true,
      system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
      messages: request.messages,
      output_config: { effort: "high" },
    });

    expect(answer.text).toBe(ANSWER);
    expect(answer.latencyMs).toBeGreaterThanOrEqual(0);
    // Cached input counts too. Unknown stays null.
    expect(answer.usage).toEqual({ ...USAGE, outputTokens: 40 });
  });

  it("has its system prompt cached, and the style on its own after it", async () => {
    const image = { type: "image/png" as const, base64: "AAAA" };
    const { fetch, llm } = setUp(good);
    for (const content of ["one", "two"]) await llm.generate({ ...request, style: "# Paper", messages: [{ role: "user", content, images: [image] }] });
    const cached = { cache_control: { type: "ephemeral" } };
    const bodies = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)) as Record<string, unknown>);
    expect(bodies[0]!.system).toEqual([{ type: "text", text: request.system, ...cached }, { type: "text", text: "# Paper", ...cached }]);
    expect(JSON.stringify(bodies[1]!.system)).toBe(JSON.stringify(bodies[0]!.system));
    // Four marks are allowed. What is different in every call gets none.
    for (const body of bodies) expect(JSON.stringify(body).match(/cache_control/g)).toHaveLength(2);
    await llm.generate({ ...request, style: "" });
    expect(sent(fetch, 2).system).toHaveLength(1);
  });

  it("counts a cache of an hour apart, because it costs more", async () => {
    const start = { input_tokens: 5, cache_creation_input_tokens: 100, cache_read_input_tokens: 0, cache_creation: { ephemeral_5m_input_tokens: 30, ephemeral_1h_input_tokens: 70 } };
    const { llm } = setUp(answered({ start }));
    expect((await llm.generate(request)).usage).toMatchObject({ uncachedInputTokens: 5, cacheWriteTokens: 30, cacheWriteHourTokens: 70, cacheReadTokens: 0 });
  });

  it.each(CLAUDE_EFFORTS)("gets the effort %s as it was set", async (reasoning) => {
    const { fetch, llm } = setUp(good, { reasoning });
    await llm.generate(request);
    expect(sent(fetch).output_config).toEqual({ effort: reasoning });
    expect(llm.effort).toBe(reasoning);
  });

  it("cannot be asked not to think", () => {
    expect(() => setUp(good, { reasoning: "none" })).toThrow('no effort "none"');
  });

  it("gets the room that a request asks for", async () => {
    const { fetch, llm } = setUp(good);
    await llm.generate({ ...request, maxOutputTokens: 32_000 });
    expect(sent(fetch).max_tokens).toBe(32_000);
  });

  it("gets pictures before the text", async () => {
    const { fetch, llm } = setUp(good);
    await llm.generate({
      ...request,
      messages: [{ role: "user", content: PROMPT, images: [{ type: "image/png", base64: "iVBORw0KGgo=" }] }],
    });
    expect(sent(fetch).messages).toStrictEqual([
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" } },
          { type: "text", text: PROMPT },
        ],
      },
    ]);
  });
});

describe("answers", () => {
  it("joins the text blocks and takes off a code block", async () => {
    const { llm } = setUp(answered({ text: ["```json\n" + ANSWER.slice(0, 5), ANSWER.slice(5) + "\n```"] }));
    expect((await llm.generate(request)).text).toBe(ANSWER);
  });

  it("puts letters and lines together again, however the stream is cut", async () => {
    const words = '{"summary":"नमस्ते 🎬 \\n data: x"}';
    for (const options of [{ size: 1 }, { size: 5, newline: "\r\n" }, { size: 1e6 }]) {
      const { llm } = setUp(() => claudeStream(claudeEvents({ text: [words] }), options));
      expect((await llm.generate(request)).text).toBe(words);
    }
  });

  it.each([
    ["cut off", "llm_truncated", { stop: "max_tokens" }],
    ["too long for the model", "llm_truncated", { stop: "model_context_window_exceeded" }],
    ["all thinking", "llm_truncated", { stop: "max_tokens", text: [] }],
    ["refused", "llm_filtered", { stop: "refusal", text: [] }],
    ["empty", "llm_bad_answer", { text: [" "] }],
    ["only thoughts", "llm_bad_answer", { text: [] }],
    ["paused", "llm_bad_answer", { stop: "pause_turn" }],
    ["without an ending", "llm_bad_answer", { stop: null }],
  ])("refuses one that is %s, and keeps what it cost", async (_name, code, changes) => {
    const { fetch, llm } = setUp(answered(changes));
    const error = await failure(llm.generate(request));
    expect(error.code).toBe(code);
    expect(error.usage).toEqual({ ...USAGE, outputTokens: 40 });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("reads the total from the end, and the thinking if it is named", async () => {
    const end = { input_tokens: 700, output_tokens: 90, output_tokens_details: { thinking_tokens: 50 } };
    const { llm } = setUp(answered({ end }));
    expect((await llm.generate(request)).usage).toEqual({ ...USAGE, uncachedInputTokens: 700, outputTokens: 90, thinkingTokens: 50 });
  });

  it("accepts one without usage", async () => {
    const { llm } = setUp(answered({ start: null, end: null }));
    expect((await llm.generate(request)).usage).toEqual(NO_USAGE);
  });
});

describe("streams that break", () => {
  const events = claudeEvents();
  // The output is not known, and one token would be a wrong number.
  const begun = { ...USAGE, outputTokens: null };

  it("never takes a stream without its end for an answer", async () => {
    // Every place where the connection can end. The text is complete long before.
    for (let count = 0; count < events.length; count += 1) {
      const { fetch, llm } = setUp(() => claudeStream(events.slice(0, count)));
      const error = await failure(llm.generate(request));
      expect(error.code, String(count)).toBe(count === 0 ? "llm_bad_answer" : "llm_unavailable");
      if (count > 0 && count < events.length - 1) expect(error.usage).toEqual(begun);
      expect(fetch).toHaveBeenCalledOnce();
    }
    // The last event is there, but not the empty line that ends it.
    const { llm } = setUp(async () => new Response((await claudeStream(events).text()).trimEnd()));
    expect((await failure(llm.generate(request))).code).toBe("llm_unavailable");
  });

  it.each([
    ["overloaded_error", "llm_unavailable"],
    ["api_error", "llm_unavailable"],
    ["rate_limit_error", "llm_limited"],
    ["invalid_request_error", "llm_rejected"],
    ["something_new", "llm_unavailable"],
  ])("reports %s in the middle as %s, and repeats nothing private", async (type, code) => {
    const { fetch, llm } = setUp(() => claudeStream([...events.slice(0, 8), { type: "error", error: { type, message: `for ${PROMPT}` } }, ...events.slice(8)]));
    const error = await failure(llm.generate(request));
    expect(error).toMatchObject({ code, usage: begun });
    expect([error.stack, String(error.cause), JSON.stringify(error)].join()).not.toContain(PROMPT);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("refuses events in another form", async () => {
    for (const bad of [{ type: "message_delta" }, { type: "content_block_delta", delta: 3 }]) {
      const { llm } = setUp(() => claudeStream([...events.slice(0, 8), bad, ...events.slice(8)]));
      expect((await failure(llm.generate(request))).code).toBe("llm_bad_answer");
    }
    const { llm } = setUp(() => new Response("data: {half\n\n"));
    expect((await failure(llm.generate(request))).code).toBe("llm_bad_answer");
  });

  it("keeps what is known of an answer that takes too long", async () => {
    const stall = async (_url: unknown, init?: RequestInit) => {
      const first = new Uint8Array(await claudeStream(events.slice(0, 8)).arrayBuffer());
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(first);
          init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason));
        },
      }));
    };
    const llm = createAnthropicProvider({ model: "m", apiKey: KEY, reasoning: "high", fetch: stall as typeof fetch });
    const error = await failure(llm.generate({ ...request, timeoutMs: 60 }));
    expect(error).toMatchObject({ code: "llm_timeout", usage: begun });
  });

  it("ends the connection once the answer is there", async () => {
    let isClosed = false;
    const all = new Uint8Array(await claudeStream(events).arrayBuffer());
    const { llm } = setUp(() => new Response(new ReadableStream({
      start: (controller) => controller.enqueue(all),
      cancel: () => void (isClosed = true),
    })));
    expect((await llm.generate(request)).text).toBe(ANSWER);
    expect(isClosed).toBe(true);
  });
});

describe("failed calls", () => {
  it.each([
    [302, "llm_bad_answer"],
    [400, "llm_rejected"],
    [401, "llm_rejected"],
    [402, "llm_limited"],
    [404, "llm_rejected"],
    [413, "llm_rejected"],
    [429, "llm_limited"],
    [500, "llm_unavailable"],
    [529, "llm_unavailable"],
  ])("turns HTTP %i into %s, tries once and repeats nothing private", async (status, code) => {
    const echo = { type: "error", error: { type: "x", message: `bad key ${KEY} for ${PROMPT}` } };
    const { fetch, llm } = setUp(() => Response.json(echo, { status }));
    const error = await failure(llm.generate(request));
    expect(error).toMatchObject({ code, status });
    expect(fetch).toHaveBeenCalledOnce();
    const everything = [error.stack, String(error.cause), JSON.stringify(error)].join();
    expect(everything).not.toContain(KEY);
    expect(everything).not.toContain(PROMPT);
  });

  it.each<[string, string, Answer]>([
    ["a lost connection", "llm_unavailable", () => Promise.reject(new TypeError(`fetch failed for ${KEY}`))],
    ["a web page", "llm_bad_answer", () => new Response("<html>")],
    ["another format", "llm_bad_answer", () => Response.json({ error: { message: "x" } })],
  ])("handles %s", async (_name, code, answer) => {
    const { fetch, llm } = setUp(answer);
    const error = await failure(llm.generate(request));
    expect(error.code).toBe(code);
    expect([error.stack, String(error.cause), JSON.stringify(error)].join()).not.toContain(KEY);
    expect(fetch).toHaveBeenCalledOnce();
  });

  /** Fails as real fetch does when its signal aborts. */
  const hang = (_url: unknown, init?: RequestInit) =>
    new Promise<never>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason as Error)));
  const slow = (timeoutMs: number, signal?: AbortSignal) =>
    createAnthropicProvider({ model: "m", apiKey: KEY, reasoning: "high", fetch: hang as typeof fetch }).generate({ ...request, timeoutMs, ...(signal ? { signal } : {}) });

  it("gives up on a call that hangs", async () => {
    const error = await failure(slow(60));
    expect(error.code).toBe("llm_timeout");
    expect(error.latencyMs).toBeGreaterThanOrEqual(50);
    expect(error.latencyMs).toBeLessThan(2_000);
  });

  it("stops when the caller does", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);
    const error = await failure(slow(5_000, caller.signal));
    expect(error.code).toBe("llm_cancelled");
  });
});
