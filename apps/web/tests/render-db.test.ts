// The export routes on an in-process Postgres. No network is used.
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { projects } from "../src/db/schema.ts";
import { describeExportFailure, readExport, startExport } from "../src/lib/render-client.ts";
import { attachmentHeader, exportKey, renderSeconds } from "../src/lib/render.ts";
import { parseWorkerEnv } from "../../../workers/media-worker/src/env.ts";
import type { Job } from "../../../workers/media-worker/src/run.ts";
import {
  createRenderHandler,
  exportKey as workerExportKey,
} from "../../../workers/media-worker/src/render.ts";
import { fakeEnv } from "./fixtures.ts";
import { createTestDb } from "./pglite.ts";
import { describeRender, failed, progress, rendered, renderTools } from "./render.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());

describeRender(env, db);

const tools = renderTools(env, db);
const { readyProject, start, startJob, tell, renderRow, runsOfJob } = tools;
afterEach(() => {
  tools.reset();
  vi.unstubAllGlobals();
});

it("sends signed addresses that outlast the deadline", async () => {
  const project = await readyProject();
  const job = await startJob(project);
  const stored = await tools.row(project.id);
  expect(job).toMatchObject({ projectId: project.id, callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/render` });
  expect((await renderRow(job.jobId))?.deadline).toEqual(new Date(job.deadline));
  const signed = (address: string) => {
    const { pathname, searchParams } = new URL(address);
    expect(Number(searchParams.get("X-Amz-Expires"))).toBeGreaterThan(env.RENDER_DEADLINE_SECONDS);
    return [pathname, searchParams.get("X-Amz-SignedHeaders")];
  };
  expect(signed(job.media.masterUrl)).toEqual([`/${env.R2_BUCKET}/${stored.playbackKey}`, "host"]);
  expect(signed(job.media.audioUrl)).toEqual([`/${env.R2_BUCKET}/${stored.audioKey}`, "host"]);
  expect(signed(job.outputUrl)).toEqual([
    `/${env.R2_BUCKET}/${exportKey(project.id, job.jobId)}`,
    "content-type;host;if-none-match",
  ]);
});

it("refuses bad requests, deleted files and too many exports", async () => {
  const project = await readyProject();
  for (const body of [{}, { requestId: "x", versionId: project.first }, { requestId: randomUUID(), versionId: project.first, userId: "x" }]) {
    expect(await start(project, { body })).toEqual({ status: 400, error: "invalid_request" });
  }
  expect(await start({ ...project, id: "x" as typeof project.id })).toMatchObject({ status: 404 });
  const keep = { mediaExpiresAt: (await tools.row(project.id)).mediaExpiresAt };
  await db.update(projects).set({ mediaExpiresAt: new Date() }).where(eq(projects.id, project.id));
  expect(await start(project)).toEqual({ status: 410, error: "media_expired" });
  await db.update(projects).set(keep).where(eq(projects.id, project.id));
  const statuses = [];
  for (let i = 0; i < 20; i += 1) statuses.push((await start(project)).status);
  expect(statuses).toEqual([...Array(19).fill(202), 429]);
});

it("rejects unsigned and wrong events without a change", async () => {
  const project = await readyProject();
  const [job, other] = [await startJob(project), await startJob(project)];
  expect(await tell(rendered(job), randomBytes(32).toString("base64url"))).toMatchObject({ status: 401 });
  for (const event of [
    { ...rendered(job), outputKey: exportKey(project.id, other.jobId) },
    { ...rendered(job), bytes: 0 },
    { ...failed(job), errorCode: "https://x/?X-Amz-Signature=1" },
    progress(job, 100),
    progress(job, -1),
  ]) {
    expect(await tell(event)).toEqual({ status: 400, error: "invalid_event" });
  }
  expect(await renderRow(job.jobId)).toMatchObject({ status: "queued", progressPct: 0 });
  expect(await runsOfJob(job.jobId)).toEqual([]);
  const unknown = { ...job, jobId: randomUUID() };
  for (const event of [progress(unknown, 1), failed(unknown), { ...rendered(unknown) }]) {
    expect(await tell(event)).toMatchObject({ status: 409 });
  }
});

it("sends jobs that the real worker accepts", async () => {
  const project = await readyProject();
  const job = await startJob(project);
  expect(workerExportKey(project.id, job.jobId)).toBe(exportKey(project.id, job.jobId));
  // The first thing a valid job does is download its files.
  const download = vi.fn(async () => new Response(null, { status: 404 }));
  vi.stubGlobal("fetch", download);
  const workerEnv = parseWorkerEnv({
    APP_ORIGIN: env.APP_ORIGIN,
    R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
    R2_BUCKET: env.R2_BUCKET,
    WORKER_DISPATCH_KEY: env.WORKER_DISPATCH_KEY,
    WORKER_CALLBACK_KEY: env.WORKER_CALLBACK_KEY,
  });
  const answers: unknown[] = [];
  await expect(
    createRenderHandler(workerEnv)(job as unknown as Job, {
      signal: new AbortController().signal,
      // And the app understands what it reports.
      send: async (event) => {
        answers.push((await tell({ ...event, jobId: job.jobId } as Parameters<typeof tell>[0])).outcome);
      },
    }),
  ).rejects.toThrow("source_missing");
  expect(download).toHaveBeenCalled();
  expect(answers).toEqual(["recorded", "recorded"]);
  expect(await renderRow(job.jobId)).toMatchObject({ status: "failed", errorMessage: "download_source_missing" });
});

describe("in the browser", () => {
  const reply = (body: unknown, status = 200) => vi.fn(async (_url: string, _init?: RequestInit) => Response.json(body, { status }));

  it("asks again after a lost answer, with the same request", async () => {
    const send = reply({ id: "job" }, 202).mockRejectedValueOnce(new TypeError("offline"));
    expect(await startExport(send, "p", "v")).toEqual({ id: "job" });
    const [first, second] = send.mock.calls.map(([, init]) => init?.body);
    expect(second).toBe(first);
    expect(JSON.parse(String(first))).toEqual({ requestId: expect.any(String) as string, versionId: "v" });
    expect(await startExport(vi.fn(() => Promise.reject(new TypeError("offline"))), "p", "v")).toEqual({ errorCode: "failed" });
    expect(await startExport(reply({ error: "x" }, 401), "p", "v")).toEqual({ errorCode: "signed_out" });
  });

  it("goes on after a short problem, and stops at a final one", async () => {
    expect(await readExport(reply({}, 500), "p", "j")).toBeNull();
    expect(await readExport(vi.fn(() => Promise.reject(new TypeError("offline"))), "p", "j")).toBeNull();
    expect(await readExport(reply({ error: "export_expired" }, 410), "p", "j")).toMatchObject({ status: "failed", errorCode: "export_expired" });
    expect(describeExportFailure("export_expired")).toContain("7 days");
    expect(describeExportFailure("some_new_code")).toBe("The export failed. Please try again.");
  });
});

describe("the file name of a download", () => {
  it.each([
    ["My clip", `filename="My clip.mp4"; filename*=UTF-8''My%20clip.mp4`],
    ["नमस्ते!", `filename="_!.mp4"; filename*=UTF-8''%E0%A4%A8%E0%A4%AE%E0%A4%B8%E0%A5%8D%E0%A4%A4%E0%A5%87!.mp4`],
    [`a"; x="b\r\nSet-Cookie: 1`, `filename="a ; x= b Set-Cookie  1.mp4"; filename*=UTF-8''a%20%3B%20x%3D%20b%20Set-Cookie%20%201.mp4`],
    ["it's (1) 50%", `filename="it's (1) 50_.mp4"; filename*=UTF-8''it%27s%20%281%29%2050%25.mp4`],
    ["../\u202e", `filename="...mp4"; filename*=UTF-8''...mp4`],
    ["", `filename="video.mp4"; filename*=UTF-8''video.mp4`],
  ])("is safe for %j", (title, expected) => {
    expect(attachmentHeader(title)).toBe(`attachment; ${expected}`);
  });
  it("keeps whole characters when it is shortened", () => {
    expect(attachmentHeader("😀".repeat(150))).toContain(`${encodeURIComponent("😀").repeat(100)}.mp4`);
  });
});

it("gives a longer video more time, up to an hour", () => {
  expect([900, 1_800, 5_400, 9_000, 20_000].map((frames) => renderSeconds(1_800, frames))).toEqual([1_800, 1_800, 2_700, 3_600, 3_600]);
  expect(renderSeconds(3_600, 9_000)).toBe(3_600);
});
