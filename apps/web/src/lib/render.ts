import { z } from "zod";
import { buildSchedule, FPS } from "@reelchemy/edl";
import {
  advanceRender,
  createRender,
  findRender,
  findRenderProject,
  findRenderSource,
  finishRender,
  saveChecks,
} from "../db/renders";
import { assetManifest } from "./assets";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import {
  type IngestContext,
  parseProjectId,
  RETENTION_MS,
  URL_MARGIN_SECONDS,
} from "./ingest";
import { requireOrigin } from "./origin";
import { presign } from "./r2";
import { takeToken } from "./rate-limit";
import { ExportChecksSchema } from "./render-checks";
import type { AuthContext } from "./refresh";
import { readWorkerEvent } from "./webhook";
import { DispatchError, dispatchJob } from "./worker";

/** Exports per user in ten minutes. */
const MAX_EXPORTS = 20;
/** Long enough for a slow download to begin. The page asks again before each. */
export const DOWNLOAD_URL_TTL_SECONDS = 10 * 60;

/** The version is the one the user was looking at when they clicked. */
const StartSchema = z.strictObject({
  requestId: z.uuid(),
  versionId: z.uuid(),
});

/** Must match exportKey in the worker's render.ts. A test compares them. */
export function exportKey(projectId: string, jobId: string): string {
  return `derived/${projectId}/${jobId}/export.mp4`;
}

/** Starts one export of one saved version. Later edits do not reach it. */
export async function startRender(
  request: Request,
  projectId: string,
  context: IngestContext,
): Promise<Response> {
  const { env } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(projectId);
  const version = await readJson(request, StartSchema);
  const started = await beginRender(context, { userId, projectId: id, ...version });
  return Response.json(started, {
    status: "error" in started ? 409 : 202,
    headers: { "cache-control": "no-store" },
  });
}

const MAX_DEADLINE_SECONDS = 3_600;
/** The setting is for a minute of video. A longer one gets more time. */
export const renderSeconds = (base: number, frames: number) =>
  Math.min(MAX_DEADLINE_SECONDS, base + Math.ceil(7.5 * Math.max(0, frames / FPS - 60)));

/** The caller has checked who asks. A repeated request gives the same export. */
export async function beginRender(
  { env, db, send = fetch }: IngestContext,
  { userId, projectId: id, requestId, versionId }: { userId: string; projectId: string; requestId: string; versionId: string },
): Promise<{ id: string } | { error: "asset_missing"; sceneId: string | null }> {
  const source = await findRenderSource(db, userId, id, versionId);
  if (!source?.playbackKey || !source.audioKey) throw new HttpError(404, "not_found");
  const repeated = await findRender(db, userId, id, { requestId });
  if (repeated) return { id: repeated.id };
  await takeToken(db, `render:${userId}`, MAX_EXPORTS);
  if ((source.mediaExpiresAt?.getTime() ?? 0) <= Date.now()) {
    throw new HttpError(410, "media_expired");
  }

  // They outlast the deadline, so a job never needs new ones.
  const seconds = renderSeconds(env.RENDER_DEADLINE_SECONDS, buildSchedule(source.edl.keepSegments).durationInFrames);
  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const manifest = await assetManifest({ env, db }, { userId, projectId: id, edl: source.edl }, expiresInSeconds);
  if (!manifest.ok) {
    return { error: "asset_missing", sceneId: manifest.sceneId };
  }

  const jobId = crypto.randomUUID();
  const started = Date.now();
  const deadline = new Date(started + seconds * 1000);
  const created = await createRender(db, { id: jobId, userId, projectId: id, versionId, requestId, deadline });
  if (!created) {
    // The same request arrived twice at once, and the other one won.
    const first = await findRender(db, userId, id, { requestId });
    if (!first) throw new HttpError(404, "not_found");
    return { id: first.id };
  }

  const [masterUrl, audioUrl, outputUrl] = await Promise.all([
    presign(env, { method: "GET", key: source.playbackKey, expiresInSeconds }),
    presign(env, { method: "GET", key: source.audioKey, expiresInSeconds }),
    presign(env, {
      method: "PUT",
      key: exportKey(id, jobId),
      expiresInSeconds,
      // The condition makes the export write-once.
      headers: { "content-type": "video/mp4", "if-none-match": "*" },
    }),
  ]);
  try {
    await dispatchJob(
      env,
      {
        kind: "render",
        jobId,
        deadline,
        input: { projectId: id, edl: source.edl, media: { masterUrl, audioUrl }, assets: manifest.assets, outputUrl },
      },
      send,
    );
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishRender(db, jobId, Date.now() - started, { errorCode: `render_${error.code}` });
    throw new HttpError(502, error.code);
  }
  return { id: jobId };
}

const latencyMs = z.int().nonnegative().max(2_147_483_647);
/** RenderEvent in the worker's render.ts. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("progress"),
    jobId: z.uuid(),
    progressPct: z.int().min(0).max(99),
  }),
  z.object({
    type: z.literal("failed"),
    jobId: z.uuid(),
    latencyMs,
    errorCode: z.string().regex(/^[a-z_]{1,64}$/),
  }),
  z.object({
    type: z.literal("succeeded"),
    jobId: z.uuid(),
    latencyMs,
    outputKey: z.string(),
    bytes: z.int().positive(),
    /** Missing from a worker that is older than this. */
    checks: ExportChecksSchema.optional(),
  }),
]);

/**
 * Hears from the worker. A repeated ending is fine and changes nothing. 409
 * tells the worker that its export is over, so it stops drawing.
 */
export async function receiveRenderEvent(
  request: Request,
  { env, db }: AuthContext,
): Promise<Response> {
  const event = await readWorkerEvent(request, env, EventSchema);
  const { jobId } = event;
  const stale = () => new HttpError(409, "stale_attempt");

  if (event.type === "progress") {
    if (!(await advanceRender(db, jobId, event.progressPct))) throw stale();
    return Response.json({ outcome: "recorded" });
  }
  if (event.type === "succeeded") {
    const projectId = await findRenderProject(db, jobId);
    if (!projectId) throw stale();
    if (event.outputKey !== exportKey(projectId, jobId)) {
      throw new HttpError(400, "invalid_event");
    }
    // First, so that a finished export always has them.
    if (event.checks) await saveChecks(db, jobId, event.checks);
  }
  const outcome = await finishRender(db, jobId, event.latencyMs, event);
  if (outcome === "stale") throw stale();
  return Response.json({ outcome });
}

/** Saves the file under the project's title, in any script. */
export function attachmentHeader(title: string): string {
  // Control and text-direction characters could disguise the file's ending.
  const safe = title.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069\\/:*?"<>|]+/gu, " ").trim();
  const name = [...safe].slice(0, 100).join("") || "video";
  const ascii = name.replace(/[^\x20-\x7e]+/g, "_").replaceAll("%", "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}.mp4"; filename*=UTF-8''${encoded}.mp4`;
}

type Render = NonNullable<Awaited<ReturnType<typeof findRender>>>;
/** What GET /api/projects/[id]/render/[jobId] answers, before it becomes JSON. */
export type RenderView = Pick<
  Render,
  "id" | "edlVersionId" | "status" | "progressPct" | "errorCode" | "checks" | "createdAt"
> & {
  /** Only once completed. Signed anew on every read. */
  download: { url: string; expiresAt: Date } | null;
};

/** Shows one export to its owner. Also how a stuck one gets noticed. */
export async function showRender(
  request: Request,
  projectId: string,
  jobId: string,
  { env, db }: AuthContext,
): Promise<Response> {
  const { userId } = await requireAuth(request, env);
  const [id, renderId] = [parseProjectId(projectId), parseProjectId(jobId)];
  let render = await findRender(db, userId, id, { id: renderId });
  const running = render?.status === "queued" || render?.status === "rendering";
  if (render && running && render.deadline.getTime() <= Date.now()) {
    const latency = render.deadline.getTime() - render.createdAt.getTime();
    await finishRender(db, renderId, Math.max(0, latency), { errorCode: "render_deadline" });
    render = await findRender(db, userId, id, { id: renderId });
  }
  if (!render) throw new HttpError(404, "not_found");

  let download: RenderView["download"] = null;
  if (render.status === "completed" && render.outputVideoKey && render.completedAt) {
    const msLeft = render.completedAt.getTime() + RETENTION_MS - Date.now();
    if (msLeft < 1_000) throw new HttpError(410, "export_expired");
    const expiresInSeconds = Math.min(DOWNLOAD_URL_TTL_SECONDS, Math.floor(msLeft / 1000));
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const url = await presign(env, {
      method: "GET",
      key: render.outputVideoKey,
      expiresInSeconds,
      responseDisposition: attachmentHeader(render.title),
    });
    download = { url, expiresAt };
  }
  const view: RenderView = {
    id: render.id,
    edlVersionId: render.edlVersionId,
    status: render.status,
    progressPct: render.progressPct,
    errorCode: render.errorCode,
    checks: render.checks,
    createdAt: render.createdAt,
    download,
  };
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}
