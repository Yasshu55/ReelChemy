import { randomUUID } from "node:crypto";
import type { EdlV1 } from "@reelchemy/edl";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.ts";
import { pipelineRuns, renderJobs } from "../src/db/schema.ts";
import type { WebEnv } from "../src/lib/env.ts";
import { respond } from "../src/lib/http.ts";
import {
  exportKey,
  receiveRenderEvent,
  type RenderView,
  showRender,
  startRender,
} from "../src/lib/render.ts";
import { signedHeaders } from "../src/lib/webhook.ts";
import type { RenderEvent } from "../../../workers/media-worker/src/render.ts";
import { historyTools, patchOf, setText } from "./history.ts";

type Tools = ReturnType<typeof historyTools>;
type Project = Awaited<ReturnType<Tools["readyProject"]>>;

export interface DispatchedRender extends Record<string, unknown> {
  jobId: string;
  projectId: string;
  deadline: string;
  edl: EdlV1;
  media: { masterUrl: string; audioUrl: string };
  assets: Record<string, unknown>[];
  outputUrl: string;
}

/** Helpers that act as the browser and the worker. */
export function renderTools(env: WebEnv, db: Db) {
  const tools = historyTools(env, db);

  async function start(
    { id, user, first }: Project,
    { requestId = randomUUID() as string, versionId = first, origin = env.APP_ORIGIN, body = undefined as unknown } = {},
  ) {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}/render`, {
      method: "POST",
      headers: { origin, cookie: user.cookie },
      body: JSON.stringify(body ?? { requestId, versionId }),
    });
    const response = await respond(() => startRender(request, id, { env, db, send: tools.send }));
    return { status: response.status, ...((await response.json()) as { id?: string; error?: string }) };
  }
  const sent = (project: { id: string }) =>
    tools.jobs.filter((job) => job.projectId === project.id && job.kind === "render") as unknown as DispatchedRender[];
  async function startJob(project: Project, options = {}) {
    const { status, id } = await start(project, options);
    expect(status).toBe(202);
    const job = sent(project).find(({ jobId }) => jobId === id);
    if (!job) throw new Error("not dispatched");
    return job;
  }

  async function tell(event: RenderEvent & { jobId: string }, key = env.WORKER_CALLBACK_KEY) {
    const path = "/api/webhooks/worker/render";
    const body = Buffer.from(JSON.stringify(event));
    const request = new Request(`${env.APP_ORIGIN}${path}`, {
      method: "POST",
      headers: signedHeaders(key, { method: "POST", path, jobId: event.jobId, body }),
      body,
    });
    const response = await respond(() => receiveRenderEvent(request, { env, db }));
    return { status: response.status, ...((await response.json()) as { outcome?: string; error?: string }) };
  }

  async function poll({ id, user }: Pick<Project, "id" | "user">, jobId: string) {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}/render/${jobId}`, {
      headers: { cookie: user.cookie },
    });
    const response = await respond(() => showRender(request, id, jobId, { env, db }));
    return { status: response.status, body: (await response.json()) as RenderView & { error?: string } };
  }

  const renderRow = async (jobId: string) => {
    const [found] = await db.select().from(renderJobs).where(eq(renderJobs.id, jobId));
    return found;
  };
  const change = (jobId: string, values: Partial<typeof renderJobs.$inferInsert>) =>
    db.update(renderJobs).set(values).where(eq(renderJobs.id, jobId));
  const runsOfJob = (jobId: string) =>
    db.select().from(pipelineRuns).where(eq(pipelineRuns.attemptId, jobId));

  return { ...tools, start, sent, startJob, tell, poll, renderRow, change, runsOfJob };
}

export const rendered = (job: DispatchedRender) => ({
  type: "succeeded" as const,
  jobId: job.jobId,
  latencyMs: 9_000,
  outputKey: exportKey(job.projectId, job.jobId),
  bytes: 4_321,
  frames: 60,
  checks: { loudness: -14.2, blackMs: 0, cutWords: 0, cutFaceFrames: 0 },
});
export const failed = (job: DispatchedRender, errorCode = "render_draw_failed") => ({
  type: "failed" as const,
  jobId: job.jobId,
  latencyMs: 700,
  errorCode,
});
export const progress = ({ jobId }: DispatchedRender, progressPct: number) => ({
  type: "progress" as const,
  jobId,
  progressPct,
});

/** Checks against a migrated database. They delete their own rows. */
export function describeRender(env: WebEnv, db: Db) {
  const tools = renderTools(env, db);
  const { readyProject, newUser, edit, start, sent, startJob, tell, poll, renderRow, change, runsOfJob } = tools;

  describe("render", { timeout: 30_000 }, () => {
    afterAll(tools.cleanUp, 30_000);

    it("starts and shows only the owner's exports", async () => {
      const [project, other] = [await readyProject(), await readyProject()];
      const stranger = { ...project, user: await newUser() };
      expect(await start(stranger)).toEqual({ status: 404, error: "not_found" });
      expect(await start({ ...project, user: { ...project.user, cookie: "" } })).toMatchObject({ status: 401 });
      expect(await start(project, { origin: "https://evil.example" })).toMatchObject({ status: 403 });
      // The user's project, but a version of someone else's.
      expect(await start(project, { versionId: other.first })).toMatchObject({ status: 404 });
      expect(sent(project)).toEqual([]);

      const job = await startJob(project);
      expect((await poll(project, job.jobId)).body).toMatchObject({ id: job.jobId, status: "queued", progressPct: 0, download: null });
      expect((await poll(stranger, job.jobId)).status).toBe(404);
      expect((await poll({ ...other, user: project.user }, job.jobId)).status).toBe(404);
      expect((await poll(other, job.jobId)).status).toBe(404);
      expect((await poll({ ...project, user: { ...project.user, cookie: "" } }, job.jobId)).status).toBe(401);
    });

    it("keeps the version it was started with", async () => {
      const project = await readyProject();
      const first = (await tools.versionsOf(project.id))[0]!;
      const job = await startJob(project);
      expect(await edit(project, patchOf(setText("Later")))).toMatchObject({ status: 200 });
      expect(job.edl).toEqual(first.edlJson);
      expect(await renderRow(job.jobId)).toMatchObject({ edlVersionId: first.id, status: "queued" });

      // An older version can be exported too.
      const again = await startJob(project);
      expect(again.edl).toEqual(first.edlJson);
      const newest = await startJob(project, { versionId: await tools.head(project.id) });
      expect(newest.edl.words[1]?.text).toBe("Later");
    });

    it("makes one export of a repeated request", async () => {
      const project = await readyProject();
      const requestId = randomUUID();
      const answers = await Promise.all([1, 2, 3].map(() => start(project, { requestId })));
      answers.push(await start(project, { requestId }));
      expect(new Set(answers.map(({ id }) => id)).size).toBe(1);
      expect(answers.map(({ status }) => status)).toEqual([202, 202, 202, 202]);
      expect(sent(project)).toHaveLength(1);
      expect(sent(project)[0]?.jobId).toBe(answers[0]?.id);
    });

    it("moves progress only up, and ends once", async () => {
      const project = await readyProject();
      const job = await startJob(project);
      await Promise.all([20, 60, 40].map((pct) => tell(progress(job, pct))));
      expect(await tell(progress(job, 30))).toMatchObject({ status: 200 });
      expect((await poll(project, job.jobId)).body).toMatchObject({ status: "rendering", progressPct: 60, download: null });

      const endings = await Promise.all([tell(rendered(job)), tell(rendered(job)), tell(rendered(job))]);
      expect(endings.map(({ outcome }) => outcome).sort()).toEqual(["duplicate", "duplicate", "recorded"]);
      expect(await tell(failed(job))).toMatchObject({ status: 200, outcome: "duplicate" });
      expect(await tell(progress(job, 70))).toMatchObject({ status: 409 });
      expect(await renderRow(job.jobId)).toMatchObject({
        status: "completed",
        progressPct: 100,
        outputVideoKey: exportKey(project.id, job.jobId),
        outputSizeBytes: 4_321,
        renderDurationMs: 9_000,
        errorMessage: null,
      });
      expect(await runsOfJob(job.jobId)).toMatchObject([
        { stage: "render", provider: "remotion", status: "success", latencyMs: 9_000, retryCount: 0, errorCode: null, userId: project.user.id },
      ]);
    });

    it("offers a signed download only when it is finished", async () => {
      const project = await readyProject();
      const [good, bad] = [await startJob(project), await startJob(project)];
      await tell(progress(good, 90));
      expect((await poll(project, good.jobId)).body.download).toBeNull();
      await Promise.all([tell(rendered(good)), tell(failed(bad))]);
      expect((await poll(project, bad.jobId)).body).toMatchObject({ status: "failed", errorCode: "render_draw_failed", download: null });

      const { body } = await poll(project, good.jobId);
      expect(body.checks).toEqual(rendered(good).checks);
      const url = new URL(body.download!.url);
      expect(url.pathname).toBe(`/${env.R2_BUCKET}/${exportKey(project.id, good.jobId)}`);
      expect(url.searchParams.get("response-content-disposition")).toMatch(/^attachment; filename="Clip\.mp4"/);
      expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
      expect(Object.keys(body).sort()).toEqual(["checks", "createdAt", "download", "edlVersionId", "errorCode", "id", "progressPct", "status"]);
      expect(JSON.stringify(await renderRow(good.jobId))).not.toContain("X-Amz");

      // R2 has deleted the file by then.
      await change(good.jobId, { completedAt: new Date(Date.now() - 7 * 86_400_000) });
      expect(await poll(project, good.jobId)).toEqual({ status: 410, body: { error: "export_expired" } });
    });

    it("fails an export that runs out of time, and never revives it", async () => {
      const project = await readyProject();
      const job = await startJob(project);
      const now = Date.now();
      await change(job.jobId, { createdAt: new Date(now - 61_000), deadline: new Date(now - 1_000) });
      const views = await Promise.all([poll(project, job.jobId), poll(project, job.jobId)]);
      for (const { body } of views) expect(body).toMatchObject({ status: "failed", errorCode: "render_deadline" });
      expect(await runsOfJob(job.jobId)).toMatchObject([{ status: "error", errorCode: "render_deadline", latencyMs: 60_000 }]);

      expect(await tell(progress(job, 99))).toMatchObject({ status: 409 });
      expect(await tell(rendered(job))).toMatchObject({ outcome: "duplicate" });
      expect((await poll(project, job.jobId)).body).toMatchObject({ status: "failed", download: null });
      expect(await runsOfJob(job.jobId)).toHaveLength(1);

      const second = await startJob(project);
      await tell(rendered(second));
      expect(await runsOfJob(second.jobId)).toMatchObject([{ status: "success", retryCount: 1 }]);
    });

    it("records a worker that cannot be reached", async () => {
      const project = await readyProject();
      tools.replies.dispatch = () => new Response(null, { status: 503 });
      const requestId = randomUUID();
      expect(await start(project, { requestId })).toEqual({ status: 502, error: "worker_rejected" });
      tools.reset();
      const { jobId } = sent(project)[0]!;
      expect((await poll(project, jobId)).body).toMatchObject({ status: "failed", errorCode: "render_worker_rejected" });
      expect(await runsOfJob(jobId)).toMatchObject([{ errorCode: "render_worker_rejected", status: "error" }]);
      // Repeating that request shows the same failure. A new click has a new ID.
      expect(await start(project, { requestId })).toMatchObject({ status: 202, id: jobId });
      expect(sent(project)).toHaveLength(1);
    });
  });
}
