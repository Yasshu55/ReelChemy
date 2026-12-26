// Runs whole ingest jobs through the real worker server and FFmpeg. Storage,
// the speech providers and the web app are stand-ins, so nothing leaves this
// machine and no credit is used.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import {
  createIngestHandler,
  outputKeys,
} from "../workers/media-worker/src/ingest.ts";
import { createWorkerServer } from "../workers/media-worker/src/local-server.ts";
import { verifySignature } from "../workers/media-worker/src/transport.ts";
import deepgram from "./fixtures/deepgram.json" with { type: "json" };
import { ffmpeg, makeClip, mediaTools } from "./fixtures/media.ts";
import sarvam from "./fixtures/sarvam.json" with { type: "json" };

const web = fakeEnv();
const env = parseWorkerEnv({
  NODE_ENV: "test",
  ...mediaTools,
  APP_ORIGIN: web.APP_ORIGIN,
  R2_ACCOUNT_ID: web.R2_ACCOUNT_ID,
  R2_BUCKET: web.R2_BUCKET,
  WORKER_DISPATCH_KEY: web.WORKER_DISPATCH_KEY,
  WORKER_CALLBACK_KEY: web.WORKER_CALLBACK_KEY,
  DEEPGRAM_API_KEY: "deepgram-key-that-must-not-leak",
  SARVAM_API_KEY: "sk_sarvam-key-that-must-not-leak",
});
const STORE = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/`;
const CALLBACK = `${env.APP_ORIGIN}/api/webhooks/worker/ingest`;
const SECRET = "X-Amz-Signature=must-not-leak";
const etag = '"abc123"';
const realFetch = fetch;

let clips = "";
let short: Buffer;
let long: Buffer;
let tooLong: Buffer;
beforeAll(async () => {
  clips = await mkdtemp(path.join(os.tmpdir(), "reelchemy-ingest-test-"));
  const make = async (name: string, seconds: number) =>
    readFile(await makeClip(clips, name, { seconds, fps: seconds > 9 ? 5 : 10 }));
  [short, long, tooLong] = await Promise.all([
    make("short.mp4", 4),
    make("long.mp4", 31),
    make("too-long.mp4", 301),
  ]);
}, 60_000);
afterAll(() => rm(clips, { recursive: true, force: true }));

type Event = Record<string, unknown> & { type: string };
type Step = (init: RequestInit | undefined) => Response | Promise<Response>;

let scratch = "";
/** Every request the worker made, by name and in order. */
let steps: string[] = [];
let events: Event[] = [];
let stored = new Map<string, Buffer>();
let source: Buffer;
let replies: Record<string, Step> = {};
let cleanups: (() => void)[] = [];

const nameOf = (url: string, init?: RequestInit) => {
  if (url === CALLBACK) return "callback";
  if (url.startsWith(`${STORE}raw/`)) return "download";
  if (url.startsWith(`${STORE}derived/`)) {
    return url.includes("master.mp4") ? "store master" : "store audio";
  }
  if (url.startsWith("https://api.deepgram.com/")) return "deepgram";
  if (url === "https://api.sarvam.ai/speech-to-text") return "sarvam";
  if (url.startsWith("https://api.sarvam.ai/")) {
    return `sarvam ${url.split("/").at(-1)}`;
  }
  if (url.startsWith("https://sarvam-store.example/")) {
    return `sarvam ${init?.method ?? "GET"}`;
  }
  throw new Error(`unexpected request: ${url}`);
};

const store: Step = async (init) => new Response(null, { status: init ? 200 : 500 });
const defaults: Record<string, Step> = {
  download: () =>
    new Response(new Uint8Array(source), {
      headers: { etag, "content-length": String(source.length) },
    }),
  "store master": store,
  "store audio": store,
  callback: () => new Response(null, { status: 204 }),
  deepgram: () => Response.json(deepgram),
  sarvam: () => Response.json(sarvam),
  "sarvam v1": () => Response.json({ job_id: "batch-1" }, { status: 202 }),
  "sarvam upload-files": () =>
    Response.json({
      upload_urls: {
        "speech.wav": { file_url: "https://sarvam-store.example/in" },
      },
      storage_container_type: "Azure",
    }),
  "sarvam PUT": () => new Response(null, { status: 201 }),
  "sarvam start": () => Response.json({}),
  "sarvam status": () =>
    Response.json({
      job_state: "Completed",
      job_details: [{ state: "Success", outputs: [{ file_name: "0.json" }] }],
    }),
  "sarvam download-files": () =>
    Response.json({
      download_urls: { "0.json": { file_url: "https://sarvam-store.example/out" } },
    }),
  "sarvam GET": () => Response.json(sarvam),
};

beforeEach(async () => {
  scratch = await mkdtemp(path.join(clips, "scratch-"));
  // os.tmpdir() reads one of these, depending on the system.
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, scratch);
  steps = [];
  events = [];
  stored = new Map();
  source = short;
  replies = {};
  cleanups = [];
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1:")) return realFetch(url, init);
    const name = nameOf(url, init);
    if (name === "callback") {
      const body = Buffer.from(init?.body as Uint8Array<ArrayBuffer>);
      const headers = new Headers(init?.headers);
      expect(
        verifySignature(env.WORKER_CALLBACK_KEY, {
          method: "POST",
          path: new URL(CALLBACK).pathname,
          body,
          header: (header) => headers.get(header),
        }),
      ).not.toBeNull();
      expect(body.toString()).not.toMatch(/must-not-leak/);
      const event = JSON.parse(body.toString()) as Event;
      // Temporary files are gone before the web app hears of an ending.
      if (event.type !== "batch") expect(await readdir(scratch)).toEqual([]);
      events.push(event);
      steps.push(event.type);
    } else {
      steps.push(name);
    }
    const response = await (replies[name] ?? defaults[name])!(init);
    if (name.startsWith("store") && response.status === 200) {
      const blob = init?.body as Blob;
      stored.set(url.split("?")[0]!, Buffer.from(await blob.arrayBuffer()));
    }
    return response;
  });
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

/** A job as the web app will send it, with any part changed. */
function makeJob(changes: Record<string, unknown> = {}) {
  const jobId = randomUUID();
  const projectId = randomUUID();
  const keys = outputKeys(projectId, jobId);
  return {
    jobId,
    kind: "ingest",
    projectId,
    callbackUrl: CALLBACK,
    deadline: new Date(Date.now() + 60_000).toISOString(),
    source: {
      url: `${STORE}raw/${randomUUID()}/${projectId}.mp4?${SECRET}`,
      etag,
      bytes: source.length,
    },
    outputs: {
      masterUrl: `${STORE}${keys.playbackKey}?${SECRET}`,
      audioUrl: `${STORE}${keys.audioKey}?${SECRET}`,
    },
    stt: { provider: "deepgram", mode: "default", batchId: null },
    ...changes,
  };
}

/** Sends a signed job to a real worker. `done` resolves when it has ended. */
async function start(job: ReturnType<typeof makeJob>) {
  let end = (_message: string) => {};
  const done = new Promise<string>((resolve) => {
    end = resolve;
  });
  const server = createWorkerServer({
    env,
    handlers: { ingest: createIngestHandler(env) },
    log: (message) => end(message),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = () => {
    server.close();
    server.closeAllConnections();
  };
  cleanups.push(stop);
  const body = Buffer.from(JSON.stringify(job));
  const { port } = server.address() as AddressInfo;
  const response = await realFetch(`http://127.0.0.1:${port}/jobs/ingest`, {
    method: "POST",
    headers: signedHeaders(env.WORKER_DISPATCH_KEY, {
      method: "POST",
      path: "/jobs/ingest",
      jobId: job.jobId,
      body,
    }),
    body,
  });
  expect(response.status).toBe(202);
  return { done, stop };
}
async function run(changes: Record<string, unknown> = {}) {
  const job = makeJob(changes);
  const message = await (await start(job)).done;
  expect(message).not.toMatch(/must-not-leak/);
  expect(await readdir(scratch)).toEqual([]);
  return job;
}
const reached = (name: string) =>
  vi.waitFor(() => expect(steps).toContain(name), { timeout: 20_000 });

describe("a finished job", { timeout: 60_000 }, () => {
  it("checks, stores and transcribes in that order, then reports once", async () => {
    const job = await run();
    expect(steps).toEqual([
      "download",
      "store master",
      "store audio",
      "deepgram",
      "succeeded",
    ]);
    const { playbackKey, audioKey } = outputKeys(job.projectId, job.jobId);
    expect(playbackKey).toContain(job.jobId);
    expect(events).toEqual([
      {
        type: "succeeded",
        jobId: job.jobId,
        latencyMs: expect.any(Number),
        transcribeMs: expect.any(Number),
        durationMs: 4_000,
        frames: 120,
        picture: { width: 90, height: 160 },
        shots: [{ startMs: 0, endMs: 4_000, faces: [] }],
        playbackKey,
        audioKey,
        analysis: { sourceDurationMs: 4_000, silences: [] },
        transcript: expect.objectContaining({
          provider: "deepgram",
          providerRequestId: deepgram.metadata.request_id,
        }),
        transcriptRaw: deepgram,
      },
    ]);
    // The stored files are the real, playable results.
    const audio = stored.get(`${STORE}${audioKey}`)!;
    expect(audio.length).toBeGreaterThan(4_000 * 48 * 4);
    const file = path.join(clips, "stored.mp4");
    await writeFile(file, stored.get(`${STORE}${playbackKey}`)!);
    await ffmpeg(["-i", file, "-f", "null", "-"]);
  });

  it("writes only new objects, with the exact signed headers", async () => {
    const seen: unknown[] = [];
    const record: Step = (init) => {
      seen.push([init?.method, init?.headers]);
      return new Response(null, { status: 200 });
    };
    replies = { "store master": record, "store audio": record };
    await run();
    expect(seen).toEqual([
      ["PUT", { "content-type": "video/mp4", "if-none-match": "*" }],
      ["PUT", { "content-type": "audio/wav", "if-none-match": "*" }],
    ]);
  });

  it("accepts its own file when storage's first answer got lost", async () => {
    let calls = 0;
    replies = {
      "store master": () => {
        calls += 1;
        if (calls === 1) throw new TypeError("connection reset");
        return new Response(null, { status: 412 });
      },
    };
    await run();
    expect(calls).toBe(2);
    expect(steps.at(-1)).toBe("succeeded");
  });

  it("reports a Sarvam batch before it starts", async () => {
    source = long;
    const job = await run({
      stt: { provider: "sarvam", mode: "codemix", batchId: null },
    });
    expect(steps.slice(3)).toEqual([
      "sarvam v1",
      "batch",
      "sarvam upload-files",
      "sarvam PUT",
      "sarvam start",
      "sarvam status",
      "sarvam download-files",
      "sarvam GET",
      "succeeded",
    ]);
    expect(events[0]).toEqual({ type: "batch", batchId: "batch-1", jobId: job.jobId });
    expect(events[1]).toMatchObject({
      transcript: { mode: "codemix", providerRequestId: "batch-1" },
    });
  });

  it("continues the batch of an earlier attempt", async () => {
    source = long;
    await run({ stt: { provider: "sarvam", mode: "default", batchId: "earlier" } });
    expect(steps).not.toContain("sarvam v1");
    expect(steps).not.toContain("sarvam start");
    expect(events).toMatchObject([
      { type: "succeeded", transcript: { providerRequestId: "earlier" } },
    ]);
  });
});

describe("a failed job", { timeout: 60_000 }, () => {
  it.each([
    ["a file over 5 minutes", () => tooLong, "media_too_long"],
    ["a file that is not video", () => Buffer.from("not a video"), "media_unsupported_media"],
  ])("refuses %s before storing or billing", async (_name, file, code) => {
    source = file();
    await run();
    expect(steps).toEqual(["download", "failed"]);
    expect(events[0]).toMatchObject({ type: "failed", errorCode: code });
  });

  it("does not pay for a transcript if the files cannot be stored", async () => {
    // Someone else's object is already there.
    replies = { "store audio": () => new Response(null, { status: 412 }) };
    await run();
    expect(steps).toEqual(["download", "store master", "store audio", "failed"]);
    expect(events[0]).toMatchObject({ errorCode: "upload_output_exists" });
  });

  it("does not start a batch whose ID the web app did not take", async () => {
    source = long;
    let calls = 0;
    replies = {
      callback: () => new Response(null, { status: ++calls === 1 ? 409 : 204 }),
    };
    await run({ stt: { provider: "sarvam", mode: "default", batchId: null } });
    expect(steps.slice(3)).toEqual(["sarvam v1", "batch", "failed"]);
    expect(events[1]).toMatchObject({ errorCode: "ingest_callback_failed" });
  });

  it("names a provider failure and pays only once", async () => {
    replies = { deepgram: () => new Response(null, { status: 402 }) };
    const job = await run();
    expect(steps.filter((step) => step === "deepgram")).toHaveLength(1);
    expect(events).toEqual([
      {
        type: "failed",
        jobId: job.jobId,
        latencyMs: expect.any(Number),
        errorCode: "stt_out_of_credit",
      },
    ]);
  });

  it("reports a source that was replaced", async () => {
    replies = { download: () => new Response(null, { status: 412 }) };
    await run();
    expect(events[0]).toMatchObject({ errorCode: "download_source_changed" });
  });

  it("touches only its own project's files", async () => {
    const other = randomUUID();
    const base = makeJob();
    const cases = [
      [
        { source: { ...base.source, url: `${STORE}raw/u/${other}.mp4?${SECRET}` } },
        "ingest_invalid_job",
        ["failed"],
      ],
      [{ stt: { provider: "other", mode: "default", batchId: null } }, "ingest_invalid_job", ["failed"]],
      [{ outputs: undefined }, "ingest_invalid_job", ["failed"]],
    ] as const;
    for (const [changes, code, expected] of cases) {
      steps = [];
      events = [];
      await run(changes);
      expect(steps).toEqual(expected);
      expect(events[0]).toMatchObject({ errorCode: code });
    }
    // Output addresses of another job, project, bucket or host.
    for (const masterUrl of [
      base.outputs.masterUrl,
      `https://evil.example/${env.R2_BUCKET}/derived/x/master.mp4`,
    ]) {
      steps = [];
      events = [];
      await run({ outputs: { masterUrl, audioUrl: base.outputs.audioUrl } });
      expect(steps).toEqual(["download", "failed"]);
      expect(events[0]).toMatchObject({ errorCode: "upload_url_not_allowed" });
    }
  });
});

describe("a stopped job", { timeout: 60_000 }, () => {
  /** Never answers, and fails when the request is aborted. */
  const hang: Step = (init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });

  it.each(["download", "store master", "deepgram"])(
    "cleans up and reports when the worker shuts down during %s",
    async (step) => {
      replies = { [step]: hang };
      const { done, stop } = await start(makeJob());
      await reached(step);
      stop();
      expect(await done).toMatch(/failed/);
      expect(await readdir(scratch)).toEqual([]);
      expect(steps.at(-1)).toBe("failed");
      expect(events).toMatchObject([{ errorCode: "ingest_stopped" }]);
    },
  );

  it("stops at the deadline", async () => {
    replies = { download: hang };
    const deadline = new Date(Date.now() + 1_500).toISOString();
    const { done } = await start(makeJob({ deadline }));
    await done;
    expect(steps).toEqual(["download", "failed"]);
    expect(events).toMatchObject([{ errorCode: "ingest_deadline" }]);
  });

  it("ends FFmpeg while it is writing, then deletes its files", async () => {
    source = long;
    const { done, stop } = await start(makeJob());
    await vi.waitFor(
      async () => {
        const files = await readdir(scratch, { recursive: true });
        expect(files.some((file) => file.endsWith("master.mp4"))).toBe(true);
      },
      { timeout: 20_000, interval: 5 },
    );
    stop();
    await done;
    expect(await readdir(scratch)).toEqual([]);
    expect(steps).toEqual(["download", "failed"]);
    expect(events).toMatchObject([{ errorCode: "ingest_stopped" }]);
  });
});

it("reaches speech providers only through the adapters", async () => {
  const folder = path.resolve(import.meta.dirname, "../workers/media-worker/src");
  const files = await readdir(folder, { recursive: true });
  const direct = [];
  for (const file of files) {
    if (!file.endsWith(".ts") || file.startsWith("stt")) continue;
    const text = await readFile(path.join(folder, file), "utf8");
    if (/api\.(deepgram|sarvam)|stt\/(?!index\.ts)\w+\.ts/.test(text)) {
      direct.push(file);
    }
  }
  expect(direct).toEqual([]);
});
