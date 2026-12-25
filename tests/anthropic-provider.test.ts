import { describe, expect, it, vi } from "vitest";
import { createAnthropicProvider } from "../apps/web/src/lib/llm/anthropic-provider.ts";
import type { ReasoningLevel } from "../apps/web/src/lib/llm/api-provider.ts";
import { LlmError } from "../apps/web/src/lib/llm/index.ts";
import { ANSWER, ANTHROPIC_ANSWER } from "./fixtures/llm.ts";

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

function setUp(answer: Answer, { reasoning = "none" as ReasoningLevel, timeoutMs = 5_000 } = {}) {
  const fetch = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => answer());
  const llm = createAnthropicProvider({ model: "claude-sonnet-5-6", apiKey: KEY, reasoning, fetch, timeoutMs });
  return { fetch, llm };
}
const sent = (fetch: ReturnType<typeof setUp>["fetch"]) => JSON.parse(String(fetch.mock.calls[0]?.[1]?.body)) as Record<string, unknown>;
const good = () => Response.json(ANTHROPIC_ANSWER);
const answered = (changes: object) => () => Response.json({ ...ANTHROPIC_ANSWER, ...changes });
const text = (value: string) => [{ type: "text", text: value }];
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
      system: request.system,
      messages: request.messages,
      output_config: { effort: "low" },
    });

    expect(answer.text).toBe(ANSWER);
    expect(answer.latencyMs).toBeGreaterThanOrEqual(0);
    // Cached input counts too. Unknown stays null.
    expect(answer.usage).toEqual({ inputTokens: 900, outputTokens: 40, thinkingTokens: null, costUsd: null });
  });

  it.each<[ReasoningLevel, string]>([
    ["none", "low"],
    ["minimal", "low"],
    ["low", "low"],
    ["medium", "medium"],
    ["high", "high"],
  ])("gets for %s the effort %s", async (reasoning, effort) => {
    const { fetch, llm } = setUp(good, { reasoning });
    await llm.generate(request);
    expect(sent(fetch).output_config).toEqual({ effort });
  });

  it("gets more room than that if a request asks for it", async () => {
    const { fetch, llm } = setUp(good);
    await llm.generate({ ...request, maxOutputTokens: 32_000 });
    expect(sent(fetch).max_tokens).toBe(32_000);
  });

  it("gets pictures before the text", async () => {
    const { fetch, llm } = setUp(good);
    await llm.generate({
      system: request.system,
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
    const { llm } = setUp(answered({ content: [...text("```json\n" + ANSWER.slice(0, 5)), ...text(ANSWER.slice(5) + "\n```")] }));
    expect((await llm.generate(request)).text).toBe(ANSWER);
  });

  it.each([
    ["cut off", "llm_truncated", { stop_reason: "max_tokens" }],
    ["all thinking", "llm_truncated", { stop_reason: "max_tokens", content: [{ type: "thinking", thinking: ANSWER }] }],
    ["refused", "llm_filtered", { stop_reason: "refusal", content: [] }],
    ["empty", "llm_bad_answer", { content: text(" ") }],
    ["only thoughts", "llm_bad_answer", { content: [{ type: "thinking", thinking: ANSWER }] }],
    ["paused", "llm_bad_answer", { stop_reason: "pause_turn" }],
    ["without an ending", "llm_bad_answer", { stop_reason: null }],
  ])("refuses one that is %s, and keeps what it cost", async (_name, code, changes) => {
    const { fetch, llm } = setUp(answered(changes));
    const error = await failure(llm.generate(request));
    expect(error.code).toBe(code);
    expect(error.usage).toEqual({ inputTokens: 900, outputTokens: 40, thinkingTokens: null, costUsd: null });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("accepts one without usage", async () => {
    const { llm } = setUp(answered({ usage: undefined }));
    expect((await llm.generate(request)).usage).toEqual({ inputTokens: null, outputTokens: null, thinkingTokens: null, costUsd: null });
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
  const slow = (timeoutMs: number) =>
    createAnthropicProvider({ model: "m", apiKey: KEY, reasoning: "none", timeoutMs, fetch: hang as typeof fetch });

  it("gives up on a call that hangs", async () => {
    const error = await failure(slow(60).generate(request));
    expect(error.code).toBe("llm_timeout");
    expect(error.latencyMs).toBeGreaterThanOrEqual(50);
    expect(error.latencyMs).toBeLessThan(2_000);
  });

  it("stops when the caller does", async () => {
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 20);
    const error = await failure(slow(5_000).generate({ ...request, signal: caller.signal }));
    expect(error.code).toBe("llm_cancelled");
  });
});
