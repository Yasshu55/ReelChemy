// deepgram.json is a hand-written sample in the documented format. No request
// leaves this machine, and no credit is used.
import { describe, expect, it, vi } from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { compileInitialEdl } from "../packages/edl/src/index.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { transcribe } from "../workers/media-worker/src/stt/index.ts";
import sample from "./fixtures/deepgram.json" with { type: "json" };

const key = "deepgram-key-that-must-not-leak";
const env = parseWorkerEnv({ ...stringsOf(fakeEnv()), DEEPGRAM_API_KEY: key });
const wav = new Uint8Array([1, 2, 3]);

function stringsOf(values: object): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).map(([name, value]) => [name, String(value)]),
  );
}
function request(changes: Partial<Parameters<typeof transcribe>[2]> = {}) {
  return {
    wav,
    durationMs: 4_000,
    mode: "default" as const,
    signal: new AbortController().signal,
    jobId: "job",
    ...changes,
  };
}
const answer = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () =>
    typeof body === "string"
      ? new Response(body, { status })
      : Response.json(body, { status }),
  );
/** The sample with other words in its best alternative. */
function withWords(words: unknown, transcript = "some words") {
  const copy = structuredClone(sample) as {
    results: { channels: { alternatives: unknown[] }[] };
  };
  copy.results.channels[0]!.alternatives[0] = { transcript, words };
  return copy;
}
const run = (body: unknown, changes = {}) =>
  transcribe(env, "deepgram", request(changes), answer(body));
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code: string; message: string }) => {
      expect(String(error)).not.toContain(key);
      return error.code;
    },
  );

describe("request", () => {
  it("sends the sound once, with the exact Nova-3 options", async () => {
    const send = answer(sample);
    await transcribe(env, "deepgram", request(), send);
    expect(send).toHaveBeenCalledOnce();
    const [input, init] = send.mock.calls[0] ?? [];
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://api.deepgram.com/v1/listen");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      model: "nova-3",
      smart_format: "true",
      utterances: "true",
      filler_words: "true",
      punctuate: "true",
    });
    expect(init).toMatchObject({
      method: "POST",
      body: wav,
      redirect: "manual",
      headers: { authorization: `Token ${key}`, "content-type": "audio/wav" },
    });
  });

  it("stops before any request without a key or with another mode", async () => {
    const send = answer(sample);
    const { DEEPGRAM_API_KEY: _key, ...without } = env;
    const cases = [
      [without, request(), "not_configured"],
      [env, request({ mode: "codemix" }), "unsupported_mode"],
      [env, request({ signal: AbortSignal.abort() }), "aborted"],
    ] as const;
    for (const [settings, input, code] of cases) {
      expect(
        await codeOf(transcribe(settings, "deepgram", input, send)),
      ).toBe(code);
    }
    expect(send).not.toHaveBeenCalled();
  });
});

describe("words", () => {
  it("reads the best alternative once and keeps the raw answer", async () => {
    const { transcript, raw } = await run(sample);
    expect(raw).toEqual(sample);
    expect(transcript).toMatchObject({
      provider: "deepgram",
      model: "nova-3",
      mode: "default",
      providerRequestId: sample.metadata.request_id,
    });
    // Display text has punctuation. "for" has none in the sample.
    expect(transcript.words.map((word) => word.text)).toEqual([
      "Um,",
      "hold",
      "the",
      "umbrella,",
      "uh,",
      "for",
      "$5.",
    ]);
  });

  it("marks only the exact tokens uh and um as fillers", async () => {
    const { transcript } = await run(sample);
    const fillers = transcript.words.filter((word) => word.isFiller);
    expect(fillers.map((word) => word.text)).toEqual(["Um,", "uh,"]);

    const words = ["UM", "uh-huh", "mhmm", "umm", "hum"].map((word, i) => ({
      word,
      start: i / 2,
      end: i / 2 + 0.4,
    }));
    const other = await run(withWords(words));
    expect(other.transcript.words.map((word) => word.isFiller)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  it("rounds to whole ms, shares overlaps and trims the end", async () => {
    const { transcript } = await run(sample);
    const times = transcript.words.map((word) => [word.startMs, word.endMs]);
    expect(times).toEqual([
      [80, 320],
      [480, 800],
      [800, 950],
      [950, 1600],
      [2100, 2400],
      [2600, 2900],
      [3100, 4000],
    ]);
    expect(transcript.words.every((w) => w.timing === "measured")).toBe(true);
  });

  it("gives the same IDs every time", async () => {
    const [first, second] = [await run(sample), await run(sample)];
    expect(first.transcript).toEqual(second.transcript);
    expect(first.transcript.words.map((word) => word.id)).toEqual(
      sample.results.channels[0]?.alternatives[0]?.words.map(
        (_word, i) => `w_000${i + 1}`,
      ),
    );
  });

  it("never invents a time or a confidence", async () => {
    const { transcript } = await run(
      withWords([
        { word: "a", start: 0, end: 1, confidence: 0 },
        { word: "b" },
        { word: "um", start: 2, end: 2 },
        { word: "d", start: 3, end: 3.5, confidence: null },
      ]),
    );
    expect(
      transcript.words.map((w) => [w.startMs, w.endMs, w.confidence, w.timing]),
    ).toEqual([
      [0, 1000, 0, "measured"],
      [1000, 2000, null, "interpolated"],
      [2000, 3000, null, "interpolated"],
      [3000, 3500, null, "measured"],
    ]);
  });

  it("trims the last word of a clip that ends in the middle of a sentence", async () => {
    const { transcript } = await run(withWords([{ word: "until", start: 3, end: 3.5 }, { word: "it's", start: 3.5, end: 5.34 }]));
    expect(transcript.words.map((w) => [w.startMs, w.endMs, w.timing])).toEqual([
      [3000, 3500, "measured"],
      [3500, 4000, "measured"],
    ]);
  });

  it("accepts a clip without speech", async () => {
    const { transcript } = await run(withWords([], ""));
    expect(transcript.words).toEqual([]);
  });

  it("compiles into a first edit that drops the fillers", async () => {
    const { transcript } = await run(sample);
    const edl = compileInitialEdl(transcript.words, {
      sourceDurationMs: 4_000,
      silences: [{ startMs: 1_600, endMs: 2_100 }],
    });
    expect(edl.words.filter((w) => w.deleted).map((w) => w.text)).toEqual([
      "Um,",
      "uh,",
    ]);
  });
});

describe("failures", () => {
  it.each([
    ["not JSON", "<html>"],
    ["an empty object", {}],
    ["no channels", { metadata: {}, results: { channels: [] } }],
    ["no alternatives", { metadata: {}, results: { channels: [{ alternatives: [] }] } }],
    ["text without words", withWords([])],
    ["words that are not a list", withWords("word")],
    ["a blank word", withWords([{ word: " ", start: 0, end: 1 }])],
    ["a time as text", withWords([{ word: "a", start: "0", end: 1 }])],
    ["a negative time", withWords([{ word: "a", start: -1, end: 1 }])],
    ["a confidence over 1", withWords([{ word: "a", start: 0, end: 1, confidence: 2 }])],
    ["a word far past the end", withWords([{ word: "a", start: 4.3, end: 4.6 }])],
    ["only an end, far past the end", withWords([{ word: "a", end: 4.3 }])],
    ["an answer that is too large", { pad: "x".repeat(4_000_001) }],
  ])("rejects %s", async (_name, body) => {
    expect(await codeOf(run(body))).toBe("invalid_response");
  });

  it.each([
    ["no times at all", [{ word: "a" }, { word: "b" }]],
    ["times out of order", [
      { word: "a", start: 2, end: 3 },
      { word: "b", start: 0, end: 1 },
    ]],
  ])("reports %s as a timing error", async (_name, words) => {
    expect(await codeOf(run(withWords(words)))).toBe("bad_timing");
  });

  it.each([
    [400, "rejected"],
    [401, "unauthorized"],
    [402, "out_of_credit"],
    [403, "unauthorized"],
    [429, "rate_limited"],
    [500, "unavailable"],
    [302, "rejected"],
  ])("answers status %i with %s, and never retries", async (status, code) => {
    const send = answer({ err_msg: `bad key ${key}` }, status);
    expect(await codeOf(transcribe(env, "deepgram", request(), send))).toBe(code);
    expect(send).toHaveBeenCalledOnce();
  });

  it("tells an abort from a network failure", async () => {
    const offline = vi.fn<typeof fetch>(() =>
      Promise.reject(new TypeError(`fetch failed ${key}`)),
    );
    expect(await codeOf(transcribe(env, "deepgram", request(), offline))).toBe(
      "unavailable",
    );
    const stalled = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new Error("stopped")),
          );
        }),
    );
    const signal = AbortSignal.timeout(50);
    expect(
      await codeOf(transcribe(env, "deepgram", request({ signal }), stalled)),
    ).toBe("aborted");
  });
});
