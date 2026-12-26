import { afterEach, describe, expect, it, vi } from "vitest";
import { openCommons } from "../apps/web/src/lib/commons.ts";
import type { LlmProvider } from "../apps/web/src/lib/llm/index.ts";
import { askModel, newRun } from "../apps/web/src/lib/llm/run.ts";
import { searchCommons } from "../apps/web/src/lib/stock.ts";
import type { WorkerEnv } from "../workers/media-worker/src/env.ts";
import { transcribe } from "../workers/media-worker/src/stt/index.ts";

const SECRET = "must-not-leak";
let lines: string[] = [];
afterEach(() => vi.restoreAllMocks());
/** What was logged, without the time of day. */
function listen() {
  lines = [];
  vi.spyOn(console, "log").mockImplementation((line: string) => void lines.push(line.replace(/^\d\d:\d\d:\d\d /, "")));
}

describe("the log", () => {
  it("shows each call to Wikimedia and its answer, but not what was searched", async () => {
    listen();
    let calls = 0;
    const send = (async () => (++calls === 1 ? new Response("", { status: 429, headers: { "retry-after": "3" } }) : Response.json({ batchcomplete: true }))) as typeof fetch;
    const commons = openCommons({ contact: `${SECRET}@example.com`, until: Date.now() + 60_000, send, pause: async () => {} });
    await searchCommons(commons, SECRET, true);
    expect(lines.map((line) => line.replace(/\d+\.\d s:/, "N s:"))).toEqual([
      "[wikimedia] searching photos",
      "[wikimedia] refused (status 429), trying again in 3.0 s",
      "[wikimedia] answered in N s: 0 photos, 0 with a free licence and a good size",
      "[wikimedia] searching videos",
      "[wikimedia] answered in N s: 0 videos, 0 with a free licence and a good size",
    ]);
  });

  it("shows which model is asked and what it used, but no prompt and no answer", async () => {
    listen();
    const usage = { uncachedInputTokens: 2, cacheWriteTokens: 100, cacheWriteHourTokens: null, cacheReadTokens: 0, outputTokens: 7, thinkingTokens: null, reportedCostUsd: null };
    const llm = { name: "anthropic", model: "claude-opus-5-6", effort: "high", canSee: true, generate: async () => ({ text: SECRET, latencyMs: 2_400, usage }) } as unknown as LlmProvider;
    await askModel(llm, newRun(), { step: "plan", system: SECRET, messages: [{ role: "user", content: SECRET }], maxOutputTokens: 10, timeoutMs: 1_000 } as never, () => ({ isValid: true }));
    expect(lines).toEqual(["[ai] plan: asking claude-opus-5-6, effort high", "[ai] plan: answered in 2.4 s, tokens: 102 in, 7 out"]);
  });

  it("shows which speech service is called and why it failed, but no key", async () => {
    listen();
    const send = (async () => new Response(SECRET, { status: 401 })) as typeof fetch;
    const request = { wav: new Uint8Array(4), durationMs: 5_000, mode: "default" as const, signal: AbortSignal.timeout(5_000), jobId: "j" };
    await expect(transcribe({ SARVAM_API_KEY: SECRET } as WorkerEnv, "sarvam", request, send)).rejects.toThrow();
    expect(lines).toEqual(["[speech] calling sarvam with 5.0 s of sound", expect.stringMatching(/^\[speech\] sarvam failed after \d+\.\d s, unauthorized$/)]);
  });
});
