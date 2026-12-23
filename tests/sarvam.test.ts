// sarvam.json is a hand-written sample in the documented format. No request
// leaves this machine, and no credit is used.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.mjs";
import { BATCH_DEADLINE_MS } from "../workers/media-worker/src/stt/batch.mjs";
import { transcribe } from "../workers/media-worker/src/stt/index.mjs";
import sample from "./fixtures/sarvam.json" with { type: "json" };

const key = "sk_sarvam-key-that-must-not-leak";
const env = parseWorkerEnv({
  ...Object.fromEntries(
    Object.entries(fakeEnv()).map(([name, value]) => [name, String(value)]),
  ),
  SARVAM_API_KEY: key,
});
const wav = new Uint8Array([1, 2, 3]);
const API = "https://api.sarvam.ai/speech-to-text";
const STORE = "https://store.example";

type Request = Parameters<typeof transcribe>[2];
const request = (changes: Partial<Request> = {}): Request => ({
  wav,
  durationMs: 4_000,
  mode: "default",
  signal: new AbortController().signal,
  jobId: "job",
  ...changes,
});
const long = (changes: Partial<Request> = {}) =>
  request({ durationMs: 45_000, ...changes });
const run = (input: Request, send: typeof fetch) =>
  transcribe(env, "sarvam", input, send);
const answer = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(async () => Response.json(body, { status }));
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: { code: string }) => {
      expect(String(error)).not.toContain(key);
      return error.code;
    },
  );
const timesOf = (result: Awaited<ReturnType<typeof transcribe>>) =>
  result.transcript.words.map((word) => [word.startMs, word.endMs]);

/**
 * A small stand-in for Sarvam's Batch API and its storage. `states` are given
 * to status calls in order, and the last one repeats. `replies` replaces the
 * answer to one step.
 */
function fakeBatch({
  states = ["Pending", "Running", "Completed"],
  result = sample as unknown,
  details = [
    { state: "Success", outputs: [{ file_name: "0.json", file_id: "0" }] },
  ] as unknown,
  container = "Azure",
  replies = {} as Record<string, () => Response>,
} = {}) {
  const steps: string[] = [];
  const queue = [...states];
  let created = 0;
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const path = url.startsWith(STORE)
      ? "storage"
      : url.slice(`${API}/job/v1`.length);
    const name =
      { "": "create", "/upload-files": "links", "/download-files": "results" }[
        path
      ] ?? (path === "storage" ? method : (path.split("/")[2] ?? path));
    steps.push(name);
    // The key goes to Sarvam only, and storage gets no trace of it.
    expect(new Headers(init?.headers).get("api-subscription-key")).toBe(
      path === "storage" ? null : key,
    );
    expect(init?.redirect).toBe("manual");
    const special = replies[name];
    if (special) return special();
    const id = path.split("/")[1];
    switch (name) {
      case "create":
        created += 1;
        return Response.json(
          { job_id: `batch-${created}`, job_state: "Accepted" },
          { status: 202 },
        );
      case "links":
        return Response.json({
          upload_urls: { "speech.wav": { file_url: `${STORE}/in?sig=1` } },
          storage_container_type: container,
        });
      case "PUT":
        return new Response(null, { status: 201 });
      case "start":
        return Response.json({ job_id: id, job_state: "Pending" });
      case "status": {
        const state = queue.length > 1 ? queue.shift() : queue[0];
        return Response.json({
          job_id: id,
          job_state: state,
          job_details: state === "Completed" ? details : [],
        });
      }
      case "results":
        return Response.json({
          download_urls: { "0.json": { file_url: `${STORE}/out?sig=2` } },
        });
      case "GET":
        return Response.json(result);
      default:
        throw new Error(`unexpected request: ${method} ${url}`);
    }
  });
  return { send, steps };
}
/** Runs all waiting time at once. */
async function fast<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  await vi.advanceTimersByTimeAsync(BATCH_DEADLINE_MS + 60_000);
  return promise;
}

describe("clips up to 30 s", () => {
  it("sends one REST request with word timing", async () => {
    const send = answer(sample);
    await run(request({ durationMs: 30_000 }), send);
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0] ?? [];
    expect(url).toBe(API);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "manual",
      headers: { "api-subscription-key": key },
    });
    const { file, ...fields } = Object.fromEntries(init?.body as FormData);
    expect(fields).toEqual({
      model: "saaras:v4",
      mode: "transcribe",
      language_code: "unknown",
      timestamp_granularity: "word",
    });
    expect(file).toMatchObject({ name: "speech.wav", type: "audio/wav" });
    expect(new Uint8Array(await (file as File).arrayBuffer())).toEqual(wav);
  });

  it("uses Batch from the first millisecond after 30 s", async () => {
    const { send, steps } = fakeBatch({ states: ["Completed"] });
    await run(request({ durationMs: 30_001 }), send);
    expect(steps[0]).toBe("create");
  });

  it.each([
    ["default", "transcribe"],
    ["transcribe", "transcribe"],
    ["codemix", "codemix"],
    ["translit", "translit"],
    ["verbatim", "verbatim"],
  ] as const)("sends the stored mode %s as %s", async (stored, sent) => {
    const send = answer(sample);
    const { transcript } = await run(request({ mode: stored }), send);
    expect((send.mock.calls[0]?.[1]?.body as FormData).get("mode")).toBe(sent);
    expect(transcript).toMatchObject({
      provider: "sarvam",
      model: "saaras:v4",
      mode: sent,
      providerRequestId: sample.request_id,
    });
  });

  it("stops before any request with a bad mode or without a key", async () => {
    const send = answer(sample);
    for (const mode of ["translate", "toString", ""]) {
      for (const durationMs of [4_000, 45_000]) {
        const input = request({ mode: mode as "default", durationMs });
        expect(await codeOf(run(input, send))).toBe("unsupported_mode");
      }
    }
    const { SARVAM_API_KEY: _key, ...without } = env;
    expect(await codeOf(transcribe(without, "sarvam", request(), send))).toBe(
      "not_configured",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it.each([
    [400, "rejected"],
    [402, "out_of_credit"],
    [403, "unauthorized"],
    [429, "rate_limited"],
    [503, "unavailable"],
  ])("answers status %i with %s, and never retries", async (status, code) => {
    const send = answer({ error: { message: `bad key ${key}` } }, status);
    expect(await codeOf(run(request(), send))).toBe(code);
    expect(send).toHaveBeenCalledOnce();
  });
});

describe("words", () => {
  it("repairs a word without times and never invents a confidence", async () => {
    const result = await run(request(), answer(sample));
    expect(result.raw).toEqual(sample);
    expect(timesOf(result)).toEqual([
      [80, 320],
      [480, 890], // the overlap is shared
      [890, 1400],
      [1400, 1800],
      [1800, 2100],
      [2500, 2800],
      [2800, 3000],
      [3000, 3200],
      [3200, 3700],
      [3700, 4000],
    ]);
    const { words } = result.transcript;
    expect(words.map((word) => word.text)).toEqual(
      sample.words.map((word) => word.text),
    );
    expect(
      words.filter((w) => w.timing === "interpolated").map((w) => w.text),
    ).toEqual(["ठीक"]);
    expect(words.every((word) => word.confidence === null)).toBe(true);
  });

  it("marks only uh and um as fillers, with or without punctuation", async () => {
    const { transcript } = await run(request(), answer(sample));
    const fillers = transcript.words.filter((word) => word.isFiller);
    expect(fillers.map((word) => word.text)).toEqual(["Um,", "uh"]);
  });

  it("accepts a clip without speech", async () => {
    for (const words of [[], undefined]) {
      const { transcript } = await run(
        request(),
        answer({ ...sample, transcript: "", words }),
      );
      expect(transcript.words).toEqual([]);
    }
  });

  it.each([
    ["text without words", { transcript: "hello", words: [] }],
    ["no word list", { transcript: "hello" }],
    ["no transcript", { words: [] }],
    ["a blank word", { transcript: "a", words: [{ text: " ", start: 0, end: 1 }] }],
    ["a time as text", { transcript: "a", words: [{ text: "a", start: "0", end: 1 }] }],
    ["a negative time", { transcript: "a", words: [{ text: "a", start: -1, end: 1 }] }],
    ["a time far past the end", { transcript: "a", words: [{ text: "a", start: 3, end: 5 }] }],
  ])("rejects %s", async (_name, body) => {
    expect(await codeOf(run(request(), answer(body)))).toBe("invalid_response");
  });

  it("reports words that all have no time", async () => {
    const words = [{ text: "a", start: null, end: null }];
    expect(
      await codeOf(run(request(), answer({ transcript: "a", words }))),
    ).toBe("bad_timing");
  });
});

describe("longer clips", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the whole file as one job and saves its ID before starting", async () => {
    const { send, steps } = fakeBatch();
    const onBatchId = vi.fn(async () => {
      steps.push("saved");
    });
    const { transcript, raw } = await fast(
      run(long({ mode: "codemix", onBatchId }), send),
    );
    expect(steps).toEqual([
      "create",
      "saved",
      "links",
      "PUT",
      "start",
      "status",
      "status",
      "status",
      "results",
      "GET",
    ]);
    expect(onBatchId).toHaveBeenCalledExactlyOnceWith("batch-1");
    const bodies = send.mock.calls.map(([, init]) => init?.body);
    expect(JSON.parse(String(bodies[0]))).toEqual({
      job_parameters: {
        model: "saaras:v4",
        mode: "codemix",
        language_code: "unknown",
        timestamp_granularity: "word",
      },
    });
    expect(JSON.parse(String(bodies[1]))).toEqual({
      job_id: "batch-1",
      files: ["speech.wav"],
    });
    expect(bodies[2]).toBe(wav);
    expect(send.mock.calls[2]?.[1]?.headers).toEqual({
      "content-type": "audio/wav",
      "x-ms-blob-type": "BlockBlob",
    });
    expect(JSON.parse(String(bodies[7]))).toEqual({
      job_id: "batch-1",
      files: ["0.json"],
    });
    expect(raw).toEqual(sample);
    expect(transcript).toMatchObject({
      mode: "codemix",
      providerRequestId: "batch-1",
    });
  });

  it("adds no offset to times after 30 s", async () => {
    const words = [
      { text: "early", start: 1, end: 1.5 },
      { text: "late", start: 31.25, end: 31.75 },
      { text: "last", start: 44.5, end: 45.1 },
    ];
    const { send } = fakeBatch({ result: { transcript: "early late last", words } });
    expect(timesOf(await fast(run(long(), send)))).toEqual([
      [1_000, 1_500],
      [31_250, 31_750],
      [44_500, 45_000],
    ]);
  });

  it("sends the Azure header only to Azure storage", async () => {
    const { send } = fakeBatch({ container: "Google" });
    await fast(run(long(), send));
    expect(send.mock.calls[2]?.[1]?.headers).toEqual({
      "content-type": "audio/wav",
    });
  });

  it("does not start a job whose ID could not be saved", async () => {
    const { send, steps } = fakeBatch();
    const onBatchId = () => Promise.reject(new Error("not saved"));
    await expect(fast(run(long({ onBatchId }), send))).rejects.toThrow("not saved");
    expect(steps).toEqual(["create"]);
  });

  describe("retries", () => {
    it.each([
      ["finished", ["Completed"], ["status", "status", "results", "GET"]],
      [
        "running",
        ["Running", "Running", "Completed"],
        ["status", "status", "status", "results", "GET"],
      ],
      [
        "never started",
        ["Accepted", "Completed"],
        ["status", "links", "PUT", "start", "status", "results", "GET"],
      ],
    ])("continues a job that is %s", async (_name, states, expected) => {
      const { send, steps } = fakeBatch({ states });
      const onBatchId = vi.fn(async () => {});
      const { transcript } = await fast(
        run(long({ batchId: "earlier", onBatchId }), send),
      );
      expect(steps).toEqual(expected);
      expect(onBatchId).not.toHaveBeenCalled();
      expect(transcript.providerRequestId).toBe("earlier");
    });

    it("waits for a job that turns out to be started already", async () => {
      const { send, steps } = fakeBatch({
        states: ["Accepted", "Completed"],
        replies: { start: () => new Response(null, { status: 400 }) },
      });
      await fast(run(long({ batchId: "earlier" }), send));
      expect(steps).not.toContain("create");
    });

    it("replaces a failed job", async () => {
      const { send, steps } = fakeBatch({ states: ["Failed", "Completed"] });
      const onBatchId = vi.fn(async () => {});
      await fast(run(long({ batchId: "earlier", onBatchId }), send));
      expect(steps.slice(0, 2)).toEqual(["status", "create"]);
      expect(onBatchId).toHaveBeenCalledExactlyOnceWith("batch-1");
    });

    it("replaces a job Sarvam no longer knows", async () => {
      let first = true;
      const known = Response.json.bind(Response);
      const { send, steps } = fakeBatch({
        replies: {
          status: () => {
            if (first) {
              first = false;
              return new Response(null, { status: 400 });
            }
            return known({
              job_state: "Completed",
              job_details: [
                { state: "Success", outputs: [{ file_name: "0.json" }] },
              ],
            });
          },
        },
      });
      await fast(run(long({ batchId: "earlier" }), send));
      expect(steps.slice(0, 2)).toEqual(["status", "create"]);
    });

    it("never pays for a second job because of a passing problem", async () => {
      for (const status of [403, 429, 500]) {
        const { send, steps } = fakeBatch({
          replies: { status: () => new Response(null, { status }) },
        });
        expect(
          await codeOf(fast(run(long({ batchId: "earlier" }), send))),
        ).not.toBe("ok");
        expect(steps).toEqual(["status"]);
      }
    });

    it("never puts an odd stored ID into an address", async () => {
      const { send, steps } = fakeBatch({ states: ["Completed"] });
      await fast(run(long({ batchId: "../../other?x=" }), send));
      expect(steps[0]).toBe("create");
    });
  });

  describe("waiting", () => {
    it("polls less and less often, then gives up at the deadline", async () => {
      const { send, steps } = fakeBatch({ states: ["Running"] });
      const started = performance.now();
      const at: number[] = [];
      const timed: typeof fetch = (input, init) => {
        if (String(input).endsWith("/status")) at.push(performance.now() - started);
        return send(input, init);
      };
      let ended = 0;
      const code = codeOf(run(long(), timed)).finally(() => {
        ended = performance.now() - started;
      });
      expect(await fast(code)).toBe("timeout");
      expect(ended).toBe(BATCH_DEADLINE_MS);
      const gaps = at.slice(1).map((time, i) => time - at[i]!);
      expect(gaps.slice(0, 3)).toEqual([2_000, 3_000, 4_500]);
      expect(Math.max(...gaps)).toBe(15_000);
      expect(at.length).toBeLessThan(50);
      expect(steps.filter((step) => step === "create")).toHaveLength(1);
    });

    it("keeps waiting through a passing status error", async () => {
      let calls = 0;
      const { send } = fakeBatch({
        replies: {
          status: () => {
            calls += 1;
            if (calls < 3) return new Response(null, { status: 500 + calls });
            return Response.json({
              job_state: "Completed",
              job_details: [
                { state: "Success", outputs: [{ file_name: "0.json" }] },
              ],
            });
          },
        },
      });
      expect(await codeOf(fast(run(long(), send)))).toBe("ok");
      expect(calls).toBe(3);
    });

    it("stops at once when the job is cancelled", async () => {
      const { send, steps } = fakeBatch({ states: ["Running"] });
      const controller = new AbortController();
      const code = codeOf(run(long({ signal: controller.signal }), send));
      await vi.advanceTimersByTimeAsync(3_000);
      const before = steps.length;
      controller.abort();
      expect(await code).toBe("aborted");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(steps).toHaveLength(before);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("failures", () => {
    const success = { state: "Success", outputs: [{ file_name: "0.json" }] };
    it.each([
      ["a failed job", { states: ["Failed"] }, "unavailable"],
      ["an unknown state", { states: ["Paused"] }, "invalid_response"],
      ["a failed file", { details: [{ state: "API Error" }] }, "unavailable"],
      ["no file", { details: [] }, "invalid_response"],
      ["two files", { details: [success, success] }, "invalid_response"],
      ["no result name", { details: [{ state: "Success" }] }, "invalid_response"],
      ["a broken result", { result: { words: 1 } }, "invalid_response"],
    ])("reports %s", async (_name, options, code) => {
      const { send } = fakeBatch(options);
      expect(await codeOf(fast(run(long(), send)))).toBe(code);
    });

    it.each([
      ["create", 402, "out_of_credit"],
      ["create", 403, "unauthorized"],
      ["start", 402, "out_of_credit"],
      ["start", 400, "rejected"],
      // An expired storage link is not a bad API key.
      ["PUT", 403, "unavailable"],
      ["GET", 403, "unavailable"],
      ["GET", 404, "unavailable"],
    ])("reports %s answering %i as %s", async (step, status, code) => {
      const { send, steps } = fakeBatch({
        replies: { [step]: () => new Response(null, { status }) },
      });
      expect(await codeOf(fast(run(long(), send)))).toBe(code);
      expect(steps.at(-1)).toBe(step);
    });

    it.each(["http://store.example/in", "file:///etc/passwd", "nonsense"])(
      "never sends sound to %s",
      async (file_url) => {
        const { send, steps } = fakeBatch({
          replies: {
            links: () =>
              Response.json({
                upload_urls: { "speech.wav": { file_url } },
                storage_container_type: "Azure",
              }),
          },
        });
        expect(await codeOf(fast(run(long(), send)))).toBe("invalid_response");
        expect(steps).toEqual(["create", "links"]);
      },
    );
  });
});
