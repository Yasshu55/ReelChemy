import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { Db } from "../src/db/client.ts";
import {
  editProposals,
  editRuns,
  edlVersions,
  pipelineRuns,
  projectAssets,
  projects,
  rateLimits,
  renderJobs,
  users,
  userStyles,
} from "../src/db/schema.ts";
import { signAccessToken } from "../src/lib/auth.ts";
import type { WebEnv } from "../src/lib/env.ts";
import { respond } from "../src/lib/http.ts";
import {
  mediaKeys,
  receiveIngestEvent,
  RETENTION_MS,
  startIngest,
} from "../src/lib/ingest.ts";
import type { ProjectView } from "../src/lib/project-view.ts";
import { showProject } from "../src/lib/project-view.ts";
import { signedHeaders } from "../src/lib/webhook.ts";
import type { IngestEvent } from "../../../workers/media-worker/src/ingest.ts";

const etag = '"abc123"';
const BYTES = 1_234;

export interface DispatchedJob extends Record<string, unknown> {
  jobId: string;
  projectId: string;
  deadline: string;
  source: { url: string; etag: string; bytes: number };
  outputs: { masterUrl: string; audioUrl: string };
  stt: { provider: string; mode: string; batchId: string | null };
}
type Changes<T> = { [K in keyof T]?: unknown };
type Succeeded = Extract<IngestEvent, { type: "succeeded" }>;

/** Helpers that act as the browser, storage and the worker. */
export function ingestTools(env: WebEnv, db: Db) {
  const userIds: string[] = [];
  const jobs: DispatchedJob[] = [];
  /** Replace to change how storage or the worker answers. */
  const replies = {
    head: (): Response =>
      new Response(null, {
        headers: {
          etag,
          "content-length": String(BYTES),
          "last-modified": new Date().toUTCString(),
        },
      }),
    dispatch: (): Response => new Response(null, { status: 202 }),
  };
  const defaults = { ...replies };
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === env.WORKER_ORIGIN) {
      const job = JSON.parse(String(init?.body)) as DispatchedJob;
      jobs.push(job);
      return replies.dispatch();
    }
    expect(init?.method).toBe("HEAD");
    expect(url.hostname).toBe(`${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`);
    return replies.head();
  });

  async function newUser() {
    const id = randomUUID();
    userIds.push(id);
    await db.insert(users).values({ id, email: `${id}@ingest.test` });
    return { id, cookie: `rc_access=${await signAccessToken(env, id)}` };
  }
  type User = Awaited<ReturnType<typeof newUser>>;

  /** A user with one project whose file has been uploaded. */
  async function newProject(user?: User) {
    const owner = user ?? (await newUser());
    const id = randomUUID();
    await db.insert(projects).values({
      id,
      userId: owner.id,
      title: "Clip",
      rawVideoKey: `raw/${owner.id}/${id}.mp4`,
      expectedBytes: BYTES,
    });
    return { id, user: owner };
  }
  type Project = Awaited<ReturnType<typeof newProject>>;

  async function start(
    { id, user }: Project,
    { body = {} as unknown, origin = env.APP_ORIGIN } = {},
  ) {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}/ingest`, {
      method: "POST",
      headers: { origin, cookie: user.cookie },
      body: JSON.stringify(body),
    });
    const response = await respond(() =>
      startIngest(request, id, { env, db, send }),
    );
    const { error } = (await response.json()) as { error?: string };
    return { status: response.status, error };
  }
  /** Starts a job and returns what the worker received. */
  async function startJob(project: Project, options = {}) {
    expect(await start(project, options)).toEqual({ status: 202 });
    return jobs.findLast((job) => job.projectId === project.id)!;
  }

  async function report(
    event: Record<string, unknown> & { jobId: string },
    key = env.WORKER_CALLBACK_KEY,
  ) {
    const path = "/api/webhooks/worker/ingest";
    const body = Buffer.from(JSON.stringify(event));
    const request = new Request(`${env.APP_ORIGIN}${path}`, {
      method: "POST",
      headers: signedHeaders(key, {
        method: "POST",
        path,
        jobId: event.jobId,
        body,
      }),
      body,
    });
    const response = await respond(() =>
      receiveIngestEvent(request, { env, db }),
    );
    return {
      status: response.status,
      ...((await response.json()) as { outcome?: string; error?: string }),
    };
  }

  async function show({ id, user }: Project) {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}`, {
      headers: { cookie: user.cookie },
    });
    const response = await respond(() => showProject(request, id, { env, db }));
    const text = await response.text();
    return {
      status: response.status,
      headers: response.headers,
      text,
      body: JSON.parse(text) as ProjectView & { error?: string },
    };
  }

  const row = async (id: string) => {
    const [found] = await db.select().from(projects).where(eq(projects.id, id));
    if (!found) throw new Error("no project");
    return found;
  };
  const runsOf = (id: string) =>
    db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id));
  const versionsOf = (id: string) =>
    db.select().from(edlVersions).where(eq(edlVersions.projectId, id));

  async function cleanUp() {
    if (userIds.length === 0) return;
    const owned = db
      .select({ id: projects.id })
      .from(projects)
      .where(inArray(projects.userId, userIds));
    await db.delete(pipelineRuns).where(inArray(pipelineRuns.userId, userIds));
    await db.delete(renderJobs).where(inArray(renderJobs.userId, userIds));
    await db.delete(editRuns).where(inArray(editRuns.userId, userIds));
    await db.delete(userStyles).where(inArray(userStyles.userId, userIds));
    await db.delete(editProposals).where(inArray(editProposals.userId, userIds));
    await db
      .update(projects)
      .set({ currentEdlVersionId: null })
      .where(inArray(projects.userId, userIds));
    await db.delete(edlVersions).where(inArray(edlVersions.projectId, owned));
    await db.delete(projectAssets).where(inArray(projectAssets.userId, userIds));
    await db.delete(projects).where(inArray(projects.userId, userIds));
    await db.delete(rateLimits).where(
      inArray(
        rateLimits.bucket,
        userIds.flatMap((id) => [`ingest:${id}`, `render:${id}`, `asset:${id}`, `asset-upload:${id}`, `plan:${id}`, `run:${id}`, `reference:${id}`, `reference-upload:${id}`]),
      ),
    );
    await db.delete(users).where(inArray(users.id, userIds));
  }

  return {
    newUser,
    newProject,
    start,
    startJob,
    report,
    show,
    row,
    runsOf,
    versionsOf,
    cleanUp,
    replies,
    jobs,
    send,
    reset: () => Object.assign(replies, defaults),
  };
}

/** What the worker reports for a finished job. The type is the worker's own. */
export function success(
  job: DispatchedJob,
  changes: Changes<Succeeded> = {},
): Succeeded & { jobId: string } {
  const event: Succeeded = {
    type: "succeeded",
    latencyMs: 5_000,
    transcribeMs: 2_000,
    durationMs: 3_000,
    frames: 90,
    picture: { width: 1080, height: 1920 },
    shots: [{ startMs: 0, endMs: 3_000, faces: [{ x: 30, y: 25, width: 30, height: 20 }] }],
    ...mediaKeys(job.projectId, job.jobId),
    analysis: {
      sourceDurationMs: 3_000,
      silences: [{ startMs: 1_000, endMs: 2_000 }],
    },
    transcript: {
      provider: job.stt.provider as "deepgram",
      model: "nova-3",
      mode: "default",
      providerRequestId: "request-1",
      words: [
        { id: "w_0001", text: "Um,", startMs: 100, endMs: 400, confidence: 0.9, isFiller: true, timing: "measured" },
        { id: "w_0002", text: "नमस्ते", startMs: 2_100, endMs: 2_900, confidence: null, isFiller: false, timing: "measured" },
      ],
    },
    transcriptRaw: { private: "vendor-evidence" },
  };
  return { ...event, ...(changes as Partial<Succeeded>), jobId: job.jobId };
}

/** Checks against a migrated database. They delete their own rows. */
export function describeIngest(env: WebEnv, db: Db) {
  const tools = ingestTools(env, db);
  const { newUser, newProject, start, startJob, report, show, row, runsOf, versionsOf } = tools;

  describe("ingest", { timeout: 30_000 }, () => {
    afterAll(tools.cleanUp, 30_000);

    it("starts only the owner's upload, bound to the checked file", async () => {
      const project = await newProject();
      const stranger = await newUser();
      const calls = tools.send.mock.calls.length;
      expect(await start({ ...project, user: stranger })).toEqual({
        status: 404,
        error: "not_found",
      });
      expect(await start({ ...project, user: { id: randomUUID(), cookie: "" } })).toMatchObject({ status: 401 });
      expect(await start(project, { origin: "https://evil.example" })).toMatchObject({ status: 403 });
      expect(tools.send.mock.calls).toHaveLength(calls);
      expect((await row(project.id)).status).toBe("uploading");

      const job = await startJob(project);
      expect(job).toMatchObject({
        projectId: project.id,
        callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/ingest`,
        source: { etag, bytes: BYTES },
        stt: { provider: "deepgram", mode: "default", batchId: null },
      });
      const stored = await row(project.id);
      expect(stored).toMatchObject({
        status: "ingesting",
        ingestJobId: job.jobId,
        rawEtag: etag,
        rawSizeBytes: BYTES,
      });
      expect(stored.ingestDeadline).toEqual(new Date(job.deadline));
      const kept = (stored.mediaExpiresAt?.getTime() ?? 0) - Date.now();
      expect(Math.abs(kept - RETENTION_MS)).toBeLessThan(60_000);

      const signed = (url: string) => {
        const { pathname, searchParams } = new URL(url);
        expect(Number(searchParams.get("X-Amz-Expires"))).toBeGreaterThan(
          env.INGEST_DEADLINE_SECONDS,
        );
        return [pathname, searchParams.get("X-Amz-SignedHeaders")];
      };
      const keys = mediaKeys(project.id, job.jobId);
      expect(signed(job.source.url)).toEqual([
        `/${env.R2_BUCKET}/${stored.rawVideoKey}`,
        "host;if-match",
      ]);
      expect(signed(job.outputs.masterUrl)).toEqual([
        `/${env.R2_BUCKET}/${keys.playbackKey}`,
        "content-type;host;if-none-match",
      ]);
      expect(signed(job.outputs.audioUrl)).toEqual([
        `/${env.R2_BUCKET}/${keys.audioKey}`,
        "content-type;host;if-none-match",
      ]);
      expect(JSON.stringify(stored)).not.toContain("X-Amz");
    });

    it("starts one job for two clicks at once", async () => {
      const project = await newProject();
      const calls = () =>
        tools.send.mock.calls.filter(([, init]) => String(init?.body).includes(project.id));
      const results = await Promise.all([start(project), start(project)]);
      expect(results).toEqual([{ status: 202 }, { status: 202 }]);
      expect(calls()).toHaveLength(1);
      expect(await start(project)).toEqual({ status: 202 });
      expect(calls()).toHaveLength(1);
    });

    it("creates one version 1 and one run, however often it is told", async () => {
      const project = await newProject();
      const job = await startJob(project);
      const event = success(job);
      const results = await Promise.all([1, 2, 3].map(() => report(event)));
      expect(results.map((r) => [r.status, r.outcome]).sort()).toEqual([
        [200, "duplicate"],
        [200, "duplicate"],
        [200, "recorded"],
      ]);
      // A late failure report cannot undo it either.
      expect(
        await report({ type: "failed", jobId: job.jobId, latencyMs: 1, errorCode: "ingest_callback_failed" }),
      ).toMatchObject({ outcome: "duplicate" });

      const [version, ...others] = await versionsOf(project.id);
      expect(others).toEqual([]);
      expect(version).toMatchObject({
        versionNumber: 1,
        parentVersionId: null,
        source: "initial_auto",
        requestId: job.jobId,
      });
      expect(version?.edlJson.words.map((word) => word.deleted)).toEqual([true, false]);
      expect(await row(project.id)).toMatchObject({
        status: "ready",
        errorMessage: null,
        currentEdlVersionId: version?.id,
        rawDurationMs: 3_000,
        ...mediaKeys(project.id, job.jobId),
        transcriptRawJson: event.transcriptRaw,
        normalizedTranscriptJson: event.transcript,
        silencesJson: event.analysis.silences,
        redoIds: [],
      });
      expect(await runsOf(project.id)).toMatchObject([
        {
          stage: "ingest",
          attemptId: job.jobId,
          userId: project.user.id,
          provider: "deepgram",
          model: "nova-3",
          latencyMs: 5_000,
          retryCount: 0,
          status: "success",
          errorCode: null,
          estimatedCostUsd: null,
        },
        { stage: "transcription", attemptId: job.jobId, provider: "deepgram", model: "nova-3", latencyMs: 2_000, status: "success", step: null },
      ]);
      expect(await start(project)).toEqual({ status: 409, error: "already_ready" });
    });

    it("takes the report of a worker that does not say how long the transcription took", async () => {
      const project = await newProject();
      const { transcribeMs: _, ...old } = success(await startJob(project));
      expect(await report(old)).toEqual({ status: 200, outcome: "recorded" });
      expect(await row(project.id)).toMatchObject({ status: "ready" });
      expect((await runsOf(project.id)).map(({ stage }) => stage)).toEqual(["ingest"]);
    });

    it("ignores an earlier attempt after a new one has started", async () => {
      const project = await newProject();
      const first = await startJob(project);
      const failed = { type: "failed", jobId: first.jobId, latencyMs: 7, errorCode: "stt_unavailable" };
      expect(await report(failed)).toEqual({ status: 200, outcome: "recorded" });
      expect(await row(project.id)).toMatchObject({ status: "failed", errorMessage: "stt_unavailable" });

      const second = await startJob(project);
      expect(second.jobId).not.toBe(first.jobId);
      for (const event of [
        failed,
        success(first),
        { type: "batch", jobId: first.jobId, batchId: "old" },
      ]) {
        expect(await report(event)).toEqual({ status: 409, error: "stale_attempt" });
      }
      expect(await row(project.id)).toMatchObject({
        status: "ingesting",
        ingestJobId: second.jobId,
        providerJobId: null,
        errorMessage: null,
      });
      expect(await report(success(second))).toMatchObject({ outcome: "recorded" });
      expect(await versionsOf(project.id)).toHaveLength(1);
      const runs = (await runsOf(project.id)).filter(({ stage }) => stage === "ingest");
      expect(runs.map((run) => [run.attemptId, run.status, run.retryCount]).sort()).toEqual(
        [
          [first.jobId, "error", 0],
          [second.jobId, "success", 1],
        ].sort(),
      );
    });

    it("fails an attempt that runs out of time, then lets it start again", async () => {
      const project = await newProject();
      const first = await startJob(project);
      expect((await show(project)).body.status).toBe("ingesting");
      const expire = () =>
        db
          .update(projects)
          .set({ ingestDeadline: new Date(Date.now() - 1_000) })
          .where(eq(projects.id, project.id));
      await expire();
      const views = await Promise.all([show(project), show(project)]);
      for (const { body } of views) {
        expect(body).toMatchObject({ status: "failed", errorCode: "ingest_deadline" });
      }
      expect(await runsOf(project.id)).toMatchObject([
        { errorCode: "ingest_deadline", latencyMs: env.INGEST_DEADLINE_SECONDS * 1000 },
      ]);
      // The late result does not revive it, and a late batch is not paid for.
      expect(await report(success(first))).toMatchObject({ outcome: "duplicate" });
      expect(await report({ type: "batch", jobId: first.jobId, batchId: "late" })).toMatchObject({ status: 409 });
      expect(await versionsOf(project.id)).toEqual([]);

      // Starting again also notices a deadline that nobody has looked at.
      await startJob(project);
      await expire();
      const third = await startJob(project);
      expect((await row(project.id)).ingestJobId).toBe(third.jobId);
      expect(await runsOf(project.id)).toHaveLength(2);
    });

    it("continues a paid provider job only for the same file and settings", async () => {
      const project = await newProject();
      const sarvam = { body: { sttProvider: "sarvam", sttMode: "codemix" } };
      const fail = (jobId: string, errorCode: string) =>
        report({ type: "failed", jobId, latencyMs: 1, errorCode });

      let job = await startJob(project, sarvam);
      expect(job.stt).toEqual({ provider: "sarvam", mode: "codemix", batchId: null });
      expect(await report({ type: "batch", jobId: job.jobId, batchId: "paid-1" })).toMatchObject({ status: 200 });
      await fail(job.jobId, "stt_timeout");

      // The choice is remembered.
      job = await startJob(project);
      expect(job.stt).toEqual({ provider: "sarvam", mode: "codemix", batchId: "paid-1" });
      await fail(job.jobId, "stt_invalid_response");
      job = await startJob(project);
      expect(job.stt.batchId).toBeNull();

      await report({ type: "batch", jobId: job.jobId, batchId: "paid-2" });
      await fail(job.jobId, "stt_timeout");
      job = await startJob(project, { body: { sttProvider: "sarvam", sttMode: "verbatim" } });
      expect(job.stt.batchId).toBeNull();
    });

    it("shows the project to its owner, with addresses that can be renewed", async () => {
      const project = await newProject();
      const job = await startJob(project);
      const waiting = await show(project);
      expect(waiting.body).toMatchObject({ status: "ingesting", media: null, current: null, versions: [] });
      await report(success(job));

      const view = await show(project);
      expect(view.status).toBe(200);
      expect(view.headers.get("cache-control")).toBe("no-store");
      const [version] = await versionsOf(project.id);
      expect(view.body).toMatchObject({
        id: project.id,
        status: "ready",
        durationMs: 3_000,
        current: { versionId: version?.id, edl: version?.edlJson },
        versions: [{ id: version?.id, versionNumber: 1, source: "initial_auto" }],
        latestRender: null,
      });
      const { media } = view.body;
      const keys = mediaKeys(project.id, job.jobId);
      const master = new URL(media?.masterUrl ?? "");
      expect(master.pathname).toBe(`/${env.R2_BUCKET}/${keys.playbackKey}`);
      expect(new URL(media?.audioUrl ?? "").pathname).toBe(`/${env.R2_BUCKET}/${keys.audioKey}`);
      expect(master.searchParams.get("X-Amz-Expires")).toBe("7200");
      // Private evidence never leaves the server.
      expect(view.text).not.toContain("vendor-evidence");
      expect(view.text).not.toMatch(/transcriptRaw|rawVideoKey|providerJob|etag/i);

      const stranger = await newUser();
      expect(await show({ ...project, user: stranger })).toMatchObject({ status: 404 });
      expect(await show({ ...project, user: { id: randomUUID(), cookie: "" } })).toMatchObject({ status: 401 });

      // Addresses never outlive the files.
      const expireIn = (ms: number) =>
        db
          .update(projects)
          .set({ mediaExpiresAt: new Date(Date.now() + ms) })
          .where(eq(projects.id, project.id));
      await expireIn(600_000);
      const last = (await show(project)).body.media;
      const left = Number(new URL(last?.masterUrl ?? "").searchParams.get("X-Amz-Expires"));
      expect(left).toBeLessThanOrEqual(600);
      expect(left).toBeGreaterThan(500);
      await expireIn(-1);
      const gone = await show(project);
      expect([gone.status, gone.body.error]).toEqual([410, "media_expired"]);
      expect(gone.text).not.toContain("X-Amz");
    });

    it("records a worker that cannot be reached", async () => {
      const project = await newProject();
      tools.replies.dispatch = () => {
        throw new TypeError("connection refused");
      };
      try {
        expect(await start(project)).toEqual({ status: 502, error: "worker_unreachable" });
      } finally {
        tools.reset();
      }
      expect(await row(project.id)).toMatchObject({ status: "failed", errorMessage: "ingest_worker_unreachable" });
      expect(await runsOf(project.id)).toMatchObject([
        { status: "error", errorCode: "ingest_worker_unreachable" },
      ]);
      await startJob(project);
    });
  });
}
