// Traces of AI edits. Nothing leaves this machine.
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelCall } from "../src/lib/llm/run.ts";
import { buildTrace, getTracer, type ModelReport } from "../src/lib/llm/tracing.ts";
import { NO_USAGE } from "../src/lib/llm/types.ts";
import { fakeEnv } from "./fixtures.ts";

const call = (values: Partial<ModelCall> = {}): ModelCall => ({
  step: "chat",
  startedAt: 1_766_448_000_000,
  latencyMs: 100,
  usage: { ...NO_USAGE, uncachedInputTokens: 200, cacheWriteTokens: 100, cacheReadTokens: 600, outputTokens: 40, thinkingTokens: 30, reportedCostUsd: 0.0004 },
  images: 0,
  retry: 0,
  errorCode: null,
  ...values,
});
const report = (calls: ModelCall[], errorCode: ModelReport["errorCode"] = null): ModelReport => ({
  stage: "ai_patch",
  attemptId: randomUUID(),
  projectId: randomUUID(),
  llm: { name: "stand-in", model: "m-1", effort: "high" },
  run: { calls, latencyMs: 100, usage: calls[0]!.usage, schemaValidFirstPass: true, repairs: 0 },
  errorCode,
});
const spansOf = (value: ModelReport) =>
  buildTrace(value, "test").resourceSpans[0]!.scopeSpans[0]!.spans.map((span) => ({
    ...span,
    values: Object.fromEntries(
      span.attributes.map(({ key, value }) => [key.replace("langfuse.observation.", ""), Object.values(value)[0]]),
    ),
  }));

const langfuse = {
  LANGFUSE_BASE_URL: "https://langfuse.example",
  LANGFUSE_PROJECT_ID: "p-1",
  LANGFUSE_SECRET_KEY: "SECRET-KEY",
};
const fetchMock = vi.fn<typeof fetch>();
const warn = vi.spyOn(console, "warn");
beforeEach(() => {
  fetchMock.mockReset();
  warn.mockReset().mockImplementation(() => undefined);
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** Sends one trace and waits for it. */
async function send() {
  let sending: Promise<void> | undefined;
  getTracer(fakeEnv(langfuse), (run) => (sending = run()))!(report([call()]));
  await sending;
}

it("counts thinking tokens once, and says what the vendor did not report", () => {
  const usage = { ...NO_USAGE, outputTokens: 5 };
  const [root, first, second] = spansOf(report([call(), call({ usage })]));
  expect(first!.values).toMatchObject({
    type: "generation",
    "metadata.step": "chat",
    "metadata.effort": "high",
    usage_details: '{"input":200,"input_cache_creation_5m":100,"cache_read_input_tokens":600,"output":10,"output_reasoning_tokens":30}',
    cost_details: '{"total":0.0004}',
  });
  expect(second!.values.usage_details).toBe('{"output":5}');
  expect(second!.values).not.toHaveProperty("cost_details");
  expect(root!.values).not.toHaveProperty("usage_details");
});

it("uses valid IDs and exact times, and gives the reason of a failure", () => {
  const value = report(
    [call(), call({ startedAt: 1_766_448_000_200, latencyMs: 50, errorCode: "llm_timeout" })],
    "llm_timeout",
  );
  const spans = spansOf(value);
  expect(new Set(spans.map(({ traceId }) => traceId))).toEqual(new Set([value.attemptId.replaceAll("-", "")]));
  expect(new Set(spans.map(({ spanId }) => spanId)).size).toBe(3);
  for (const { traceId, spanId } of spans) {
    expect(traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(spanId).toMatch(/^[0-9a-f]{16}$/);
  }
  expect(spans[0]).toMatchObject({
    startTimeUnixNano: "1766448000000000000",
    endTimeUnixNano: "1766448000250000000",
    status: { code: 2, message: "llm_timeout" },
  });
});

it("does nothing without settings", () => {
  expect(getTracer(fakeEnv(), () => undefined)).toBeNull();
});

it("sends to the chosen region, and only after the response", async () => {
  fetchMock.mockResolvedValue(Response.json({}));
  const defer = vi.fn();
  getTracer(fakeEnv(langfuse), defer)!(report([call()]));
  expect(defer).toHaveBeenCalledOnce();
  expect(fetchMock).not.toHaveBeenCalled();
  await send();
  expect(fetchMock.mock.calls[0]![0]).toBe("https://langfuse.example/api/public/otel/v1/traces");
  expect(warn).not.toHaveBeenCalled();
});

it("survives an outage and logs neither key nor address", async () => {
  fetchMock.mockResolvedValueOnce(new Response("SECRET-KEY", { status: 401 }));
  fetchMock.mockRejectedValueOnce(new TypeError("SECRET-KEY at https://langfuse.example"));
  await send();
  await send();
  getTracer(fakeEnv(langfuse), () => {
    throw new Error("no request");
  })!(report([call()]));
  expect(warn.mock.calls).toEqual([
    ["AI trace not sent: HTTP 401"],
    ["AI trace not sent: TypeError"],
    ["AI trace not sent: could not start"],
  ]);
});

it("wants all three settings, and a safe address", () => {
  const { LANGFUSE_SECRET_KEY: _, ...partial } = langfuse;
  expect(() => fakeEnv(partial)).toThrow("LANGFUSE_SECRET_KEY: missing");
  expect(() => fakeEnv({ ...langfuse, LANGFUSE_BASE_URL: "http://langfuse.example" })).toThrow(
    "LANGFUSE_BASE_URL: must use https",
  );
  expect(() => fakeEnv({ ...langfuse, LANGFUSE_BASE_URL: "https://langfuse.example/api" })).toThrow(
    "LANGFUSE_BASE_URL: must be an exact origin",
  );
});
