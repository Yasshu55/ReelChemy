// The ingest routes on an in-process Postgres. No network is used.
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  describeFailure,
  readProgress,
  startProcessing,
} from "../src/lib/ingest-client.ts";
import { mediaKeys } from "../src/lib/ingest.ts";
import { parseWorkerEnv } from "../../../workers/media-worker/src/env.mjs";
import {
  createIngestHandler,
  outputKeys,
} from "../../../workers/media-worker/src/ingest.mjs";
import type { Job } from "../../../workers/media-worker/src/local-server.mjs";
import { fakeEnv } from "./fixtures.ts";
import { describeIngest, ingestTools, success } from "./ingest.ts";
import { createTestDb } from "./pglite.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());

describeIngest(env, db);

const tools = ingestTools(env, db);
const { newProject, start, startJob, report, row, runsOf, versionsOf } = tools;
afterEach(() => {
  tools.reset();
  vi.unstubAllGlobals();
});

describe("the upload check", () => {
  const head = (headers: Record<string, string>, status = 200) => () =>
    new Response(null, {
      status,
      headers: {
        etag: '"abc123"',
        "content-length": "1234",
        "last-modified": new Date().toUTCString(),
        ...headers,
      },
    });
  it.each([
    ["is missing", head({}, 404), 409, "upload_missing"],
    ["has another size", head({ "content-length": "1233" }), 409, "upload_missing"],
    ["has a weak ETag", head({ etag: 'W/"abc"' }), 502, "storage_unavailable"],
    ["cannot be read", head({}, 403), 502, "storage_unavailable"],
    [
      "is over seven days old",
      head({ "last-modified": new Date(Date.now() - 8 * 86_400_000).toUTCString() }),
      410,
      "media_expired",
    ],
  ])("starts nothing if the file %s", async (_name, reply, status, error) => {
    const project = await newProject();
    tools.replies.head = reply;
    expect(await start(project)).toEqual({ status, error });
    expect(await row(project.id)).toMatchObject({ status: "uploading", ingestJobId: null });
  });

  it("hides the signed address when storage cannot be reached", async () => {
    const project = await newProject();
    tools.replies.head = () => {
      throw new TypeError("fetch failed https://x/?X-Amz-Signature=secret");
    };
    expect(await start(project)).toEqual({ status: 502, error: "storage_unavailable" });
  });

  it("rejects bad settings, IDs and too many attempts", async () => {
    const project = await newProject();
    for (const body of [
      { sttProvider: "other", sttMode: "default" },
      { sttProvider: "deepgram", sttMode: "codemix" },
      { sttProvider: "sarvam", sttMode: "translate" },
      { sttProvider: "sarvam" },
      { userId: randomUUID() },
      [],
    ]) {
      expect(await start(project, { body })).toEqual({ status: 400, error: "invalid_request" });
    }
    expect(await start({ ...project, id: "1' or true" as typeof project.id })).toMatchObject({ status: 404 });
    tools.replies.head = head({}, 404);
    const results = [];
    for (let i = 0; i < 21; i += 1) results.push((await start(project)).status);
    expect(results).toEqual([...Array(20).fill(409), 429]);
  });
});

describe("worker events", () => {
  it("rejects unsigned and wrong results without a change", async () => {
    const project = await newProject();
    const job = await startJob(project);
    const other = randomBytes(32).toString("base64url");
    expect(await report(success(job), other)).toMatchObject({ status: 401 });
    const good = success(job);
    for (const changes of [
      { playbackKey: mediaKeys(randomUUID(), job.jobId).playbackKey },
      { audioKey: `raw/${project.id}` },
      { durationMs: 2_999 },
      { analysis: { sourceDurationMs: 60_001, silences: [] }, durationMs: 60_001 },
      { transcript: { ...good.transcript, provider: "sarvam" } },
      { transcript: { ...good.transcript, words: [{ id: "w" }] } },
    ]) {
      expect(await report(success(job, changes))).toEqual({
        status: 400,
        error: "invalid_event",
      });
    }
    // A word past the end of the video fails only when version 1 is compiled.
    const [word] = good.transcript.words;
    const late = { ...word!, startMs: 2_900, endMs: 3_500 };
    expect(
      await report(success(job, { transcript: { ...good.transcript, words: [late] } })),
    ).toMatchObject({ status: 400 });
    expect((await row(project.id)).status).toBe("ingesting");
    expect(await versionsOf(project.id)).toEqual([]);
    expect(await runsOf(project.id)).toEqual([]);
  });

  it("saves nothing if any part of a result cannot be saved", async () => {
    const project = await newProject();
    const job = await startJob(project);
    // Postgres JSON cannot hold this character.
    const event = success(job, { transcriptRaw: { text: "\u0000" } });
    await expect(report(event)).rejects.toThrow();
    expect((await row(project.id)).status).toBe("ingesting");
    expect(await versionsOf(project.id)).toEqual([]);
    expect(await runsOf(project.id)).toEqual([]);
  });

  it("answers 409 for a job that never existed", async () => {
    expect(
      await report({ type: "failed", jobId: randomUUID(), latencyMs: 1, errorCode: "x" }),
    ).toMatchObject({ status: 409 });
  });
});

it("sends jobs that the real worker accepts", async () => {
  const project = await newProject();
  const job = await startJob(project);
  expect(outputKeys(job.projectId, job.jobId)).toEqual(mediaKeys(project.id, job.jobId));

  // The first thing a valid job does is download its source.
  const download = vi.fn(async () => new Response(null, { status: 412 }));
  vi.stubGlobal("fetch", download);
  const events: Record<string, unknown>[] = [];
  const workerEnv = parseWorkerEnv({
    APP_ORIGIN: env.APP_ORIGIN,
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
    R2_BUCKET: env.R2_BUCKET,
    WORKER_DISPATCH_KEY: env.WORKER_DISPATCH_KEY,
    WORKER_CALLBACK_KEY: env.WORKER_CALLBACK_KEY,
  });
  await expect(
    createIngestHandler(workerEnv)(job as unknown as Job, {
      signal: new AbortController().signal,
      send: async (event) => {
        events.push({ ...event, jobId: job.jobId });
      },
    }),
  ).rejects.toThrow("source_changed");
  expect(download).toHaveBeenCalledOnce();

  // And the app understands what it reports.
  const [event] = events;
  expect(await report(event as { jobId: string })).toMatchObject({ outcome: "recorded" });
  expect((await row(project.id)).errorMessage).toBe("download_source_changed");
});

describe("in the browser", () => {
  const reply = (body: unknown, status = 200) =>
    vi.fn(async () => Response.json(body, { status }));

  it("reports whether processing started", async () => {
    const ok = reply({ status: "ingesting" }, 202);
    expect(await startProcessing(ok, "p")).toBeNull();
    expect(ok).toHaveBeenCalledWith("/api/projects/p/ingest", expect.objectContaining({ method: "POST" }));
    expect(await startProcessing(reply({ error: "already_ready" }, 409), "p")).toBeNull();
    expect(await startProcessing(reply({ error: "upload_missing" }, 409), "p")).toBe("upload_missing");
    expect(await startProcessing(reply({ error: "unauthenticated" }, 401), "p")).toBe("signed_out");
    const offline = vi.fn(() => Promise.reject(new TypeError("offline")));
    expect(await startProcessing(offline, "p")).toBe("failed");
    expect(await readProgress(offline, "p")).toBeNull();
  });

  it("reads progress, and says when the files are gone", async () => {
    const body = { status: "failed", errorCode: "stt_timeout", title: "x" };
    expect(await readProgress(reply(body), "p")).toEqual({ status: "failed", errorCode: "stt_timeout" });
    expect(await readProgress(reply({ error: "media_expired" }, 410), "p")).toEqual({ status: "failed", errorCode: "media_expired" });
    expect(await readProgress(reply({}, 500), "p")).toBeNull();
  });

  it("offers another try only when it can help", () => {
    expect(describeFailure("media_too_long")).toEqual({
      message: "This video is over 60 seconds.",
      canRetry: false,
    });
    expect(describeFailure("media_new_code").canRetry).toBe(false);
    expect(describeFailure("process_not_found").message).toContain("FFmpeg");
    expect(describeFailure("upload_missing").canRetry).toBe(false);
    for (const code of ["stt_timeout", "ingest_deadline", "unknown", null]) {
      expect(describeFailure(code).canRetry).toBe(true);
    }
  });
});
