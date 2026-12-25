// Words behind the speaker in the preview (SPEC.md §7.7). An export finds the
// outlines by itself, so nothing here can hold one up.
import { type CutoutPart, CutoutPartSchema, type EdlV1, giantStretches, limitStretches, MAX_CUTOUT_FRAMES, shotsIn, type Stretch, uncovered } from "@reelchemy/edl";
import { z } from "zod";
import {
  createCutout,
  failOverdueCutouts,
  findCutoutJob,
  findCutoutSource,
  finishCutout,
  listCutouts,
} from "../db/cutouts";
import { requireAuth } from "./auth";
import { HttpError } from "./http";
import { type IngestContext, parseProjectId, URL_MARGIN_SECONDS } from "./ingest";
import { requireOrigin } from "./origin";
import { PLAYBACK_URL_TTL_SECONDS, presign } from "./r2";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { readWorkerEvent } from "./webhook";
import { DispatchError, dispatchJob } from "./worker";

/** Jobs per user in ten minutes. */
const MAX_JOBS = 20;
/** The worker makes one at a time, so a job may have to wait for others. */
const DEADLINE_SECONDS = 15 * 60;
/** After that a part keeps its words in front of the speaker. */
const MAX_ATTEMPTS = 2;

/** Must match cutoutKey in the worker's cutout/job.ts. A test compares them. */
export const cutoutKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/cutout.mp4`;

/** What POST /api/projects/[id]/cutouts answers. */
export interface CutoutsView {
  /** Ask again in a few seconds. */
  isRunning: boolean;
  cutouts: { url: string; parts: CutoutPart[] }[];
}

/** Only where somebody is known to be. There is nothing to cut out elsewhere. */
function wantedStretches(edl: EdlV1): Stretch[] {
  const views = edl.views ?? [];
  if (!edl.meta.picture || views.length === 0) return [];
  return limitStretches(giantStretches(edl)).filter((stretch) => shotsIn(stretch, views).some(({ faces }) => faces.length > 0));
}

const touches = (a: Stretch, b: Stretch) => a.startFrame < b.endFrame && b.startFrame < a.endFrame;

/** Gives the outlines for the current edit, and starts a job for missing ones. */
export async function prepareCutouts(request: Request, projectId: string, { env, db, send = fetch }: IngestContext): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(projectId);
  const source = await findCutoutSource(db, userId, id);
  if (!source?.playbackKey) throw new HttpError(404, "not_found");
  const secondsLeft = Math.floor(((source.mediaExpiresAt?.getTime() ?? 0) - Date.now()) / 1000);
  if (secondsLeft < 1) throw new HttpError(410, "media_expired");

  const { edl } = source;
  const wanted = wantedStretches(edl);
  await failOverdueCutouts(db, id);
  const rows = await listCutouts(db, userId, id);
  const ready = rows.flatMap(({ status, parts, outputKey }) => (status === "ready" && parts && outputKey ? [{ parts, outputKey }] : []));
  let isRunning = rows.some(({ status }) => status === "processing");
  // One video holds a whole scene, so parts of two videos do not add up.
  const missing = wanted.filter(
    (stretch) =>
      ready.every(({ parts }) => uncovered([stretch], parts).length > 0) &&
      rows.filter(({ status, stretches }) => status === "failed" && stretches.some((one) => touches(one, stretch))).length < MAX_ATTEMPTS,
  );
  if (!isRunning && missing.length > 0) {
    await takeToken(db, `cutout:${userId}`, MAX_JOBS);
    await start({ env, db, send }, { userId, projectId: id, playbackKey: source.playbackKey, edl, stretches: missing });
    isRunning = true;
  }
  const expiresInSeconds = Math.min(PLAYBACK_URL_TTL_SECONDS, secondsLeft);
  const useful = ready.filter(({ parts }) => parts.some((part) => wanted.some((stretch) => touches(part, stretch))));
  const view: CutoutsView = {
    isRunning,
    cutouts: await Promise.all(
      useful.map(async ({ parts, outputKey }) => ({ parts, url: await presign(env, { method: "GET", key: outputKey, expiresInSeconds }) })),
    ),
  };
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}

async function start(
  { env, db, send }: Required<IngestContext>,
  { userId, projectId, playbackKey, edl, stretches }: { userId: string; projectId: string; playbackKey: string; edl: EdlV1; stretches: Stretch[] },
): Promise<void> {
  const jobId = crypto.randomUUID();
  const started = Date.now();
  const deadline = new Date(started + DEADLINE_SECONDS * 1000);
  // Another tab was faster, and its job is as good.
  if (!(await createCutout(db, { id: jobId, userId, projectId, stretches, deadline }))) return;
  const expiresInSeconds = DEADLINE_SECONDS + URL_MARGIN_SECONDS;
  const [masterUrl, outputUrl] = await Promise.all([
    presign(env, { method: "GET", key: playbackKey, expiresInSeconds }),
    presign(env, {
      method: "PUT",
      key: cutoutKey(projectId, jobId),
      expiresInSeconds,
      headers: { "content-type": "video/mp4", "if-none-match": "*" },
    }),
  ]);
  const { picture } = edl.meta;
  try {
    await dispatchJob(env, { kind: "cutout", jobId, deadline, input: { projectId, masterUrl, picture, views: edl.views, stretches, outputUrl } }, send);
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishCutout(db, jobId, Date.now() - started, { errorCode: `cutout_${error.code}` });
    throw new HttpError(502, error.code);
  }
}

const latencyMs = z.int().nonnegative().max(2_147_483_647);
/** CutoutEvent in the worker's cutout/job.ts. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("failed"), jobId: z.uuid(), latencyMs, errorCode: z.string().regex(/^[a-z_]{1,64}$/) }),
  z.object({
    type: z.literal("succeeded"),
    jobId: z.uuid(),
    latencyMs,
    outputKey: z.string(),
    parts: z.array(CutoutPartSchema).min(1).max(MAX_CUTOUT_FRAMES),
  }),
]);

/** Hears from the worker. A repeated ending is fine and changes nothing. */
export async function receiveCutoutEvent(request: Request, { env, db }: AuthContext): Promise<Response> {
  const event = await readWorkerEvent(request, env, EventSchema);
  const { jobId } = event;
  const stale = () => new HttpError(409, "stale_attempt");
  if (event.type === "succeeded") {
    const job = await findCutoutJob(db, jobId);
    if (!job) throw stale();
    const isWhole = uncovered(job.stretches, event.parts).length === 0;
    if (event.outputKey !== cutoutKey(job.projectId, jobId) || !isWhole) throw new HttpError(400, "invalid_event");
  }
  const outcome = await finishCutout(db, jobId, event.latencyMs, event);
  if (outcome === "stale") throw stale();
  return Response.json({ outcome });
}
