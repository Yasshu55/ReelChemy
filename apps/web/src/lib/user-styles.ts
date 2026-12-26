// A style from a reference video of the user (SPEC.md §6.10): the upload, the
// job that reads it, the call that writes it, and what the browser sees. The
// video is no asset of a project, so no edit can ever show it.
import { ReferenceMeasuresSchema, ownStyleId } from "@reelchemy/edl";
import { findStyleProblems } from "@reelchemy/remotion/style-check";
import { z } from "zod";
import { findProject } from "../db/projects";
import { findRun } from "../db/runs";
import {
  createUserStyle,
  deleteUserStyle,
  failOverdueStyles,
  findStyleJob,
  findUserStyle,
  finishUserStyle,
  listUserStyles,
  saveMeasures,
  startUserStyle,
  type UserStyle,
} from "../db/user-styles";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { type IngestContext, ingestSeconds, parseProjectId, readUpload, URL_MARGIN_SECONDS } from "./ingest";
import { framesKey } from "./keyframes";
import type { LlmImage, LlmProvider } from "./llm";
import { talkTime } from "./llm/limits";
import { requestStyle } from "./llm/reference";
import type { Tracer } from "./llm/tracing";
import { requireOrigin } from "./origin";
import { recordRun } from "./proposals";
import { presign, presignUpload } from "./r2";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { readPictures } from "./stills";
import { userStillKey } from "./style-stills";
import { recordWorkerTime } from "./telemetry";
import { MAX_FILE_BYTES, videoContentType, videoExtension } from "./upload-rules";
import { readWorkerEvent } from "./webhook";
import { DispatchError, dispatchJob } from "./worker";

/** Uploads and starts, each per user in ten minutes. Every start pays for a transcription and a model. */
const MAX_UPLOADS = 20;
const MAX_STARTS = 10;
/** For the model with its repair, the pictures around it and a slow start. */
const WRITING_MS = talkTime("style") + 120_000;
const STORAGE_TIMEOUT_MS = 30_000;
const STILL_URL_SECONDS = 3_600;
const noStore = { headers: { "cache-control": "no-store" } };

const CreateSchema = z.strictObject({
  filename: z.string().min(1).max(255),
  contentLength: z.int().min(1).max(MAX_FILE_BYTES),
  /** Without this yes no video is taken. The time is stored with it. */
  rightsConfirmed: z.literal(true),
  /** Set when trying again, to sign a new address for the same upload. */
  referenceId: z.uuid().optional(),
});
export interface ReferenceTicket {
  referenceId: string;
  uploadUrl: string;
  contentType: string;
}

/** Makes room for a reference video next to the raw footage of a project, and signs its upload. */
export async function addReference(request: Request, project: string, { env, db }: AuthContext): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(project);
  const { filename, contentLength: expectedBytes, referenceId } = await readJson(request, CreateSchema);
  const extension = videoExtension(filename);
  if (!extension) throw new HttpError(400, "unsupported_type");
  await takeToken(db, `reference-upload:${userId}`, MAX_UPLOADS);

  let row: UserStyle | null | "full";
  if (referenceId) {
    row = await findUserStyle(db, userId, referenceId);
    const isSame = row?.projectId === projectId && row.status === "uploading" && row.expectedBytes === expectedBytes && row.rawKey.endsWith(`.${extension}`);
    if (!isSame) row = null;
  } else {
    const id = crypto.randomUUID();
    row = await createUserStyle(db, { id, userId, projectId, rawKey: `raw/${userId}/${id}.${extension}`, expectedBytes });
  }
  if (row === "full") throw new HttpError(409, "too_many_styles");
  if (!row) throw new HttpError(404, "not_found");
  const contentType = videoContentType(extension);
  const ticket: ReferenceTicket = { referenceId: row.id, uploadUrl: await presignUpload(env, { key: row.rawKey, contentType, contentLength: expectedBytes }), contentType };
  // The URL grants access by itself, so it must not be cached or logged.
  return Response.json(ticket, noStore);
}

/** Checks an uploaded reference video and starts the job that reads it. */
export async function startReference(request: Request, style: string, { env, db, send = fetch }: IngestContext): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(style);
  await takeToken(db, `reference:${userId}`, MAX_STARTS);
  const accepted = () => Response.json({ status: "processing" }, { status: 202, ...noStore });
  const row = await findUserStyle(db, userId, id);
  const project = row?.projectId && (await findProject(db, userId, row.projectId));
  if (!row || !project) throw new HttpError(404, "not_found");
  // A second click is not an error, and nothing is paid twice.
  if (row.status !== "uploading") return accepted();

  const { etag } = await readUpload(env, row.rawKey, row.expectedBytes, send);
  const jobId = crypto.randomUUID();
  const startedAt = Date.now();
  const seconds = ingestSeconds(env, row.expectedBytes);
  const deadline = new Date(startedAt + seconds * 1_000);
  if (!(await startUserStyle(db, userId, id, { jobId, rawEtag: etag, deadline }))) return accepted();
  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const [url, outputUrl] = await Promise.all([
    presign(env, { method: "GET", key: row.rawKey, expiresInSeconds, headers: { "if-match": etag } }),
    presign(env, { method: "PUT", key: framesKey(project.id, jobId), expiresInSeconds, headers: { "content-type": "application/json", "if-none-match": "*" } }),
  ]);
  try {
    const { sttProvider: provider, sttMode: mode } = project;
    await dispatchJob(env, { kind: "reference", jobId, deadline, input: { projectId: project.id, styleId: id, source: { url, etag, bytes: row.expectedBytes }, outputUrl, stt: { provider, mode } } }, send);
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishUserStyle(db, jobId, { errorCode: `reference_${error.code}` });
    await recordWorkerTime(db, { userId, projectId: project.id, stage: "reference", attemptId: jobId, provider: "worker", latencyMs: Date.now() - startedAt, errorCode: `reference_${error.code}` });
    throw new HttpError(502, error.code);
  }
  return accepted();
}

const latencyMs = z.int().nonnegative().max(2_147_483_647);
/** ReferenceEvent in the worker's reference/job.ts. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("failed"), jobId: z.uuid(), latencyMs, errorCode: z.string().regex(/^[a-z_]{1,64}$/) }),
  z.object({
    type: z.literal("succeeded"),
    jobId: z.uuid(),
    latencyMs,
    measures: ReferenceMeasuresSchema,
    frames: z.array(z.object({ ms: z.int().nonnegative(), shot: z.int().positive(), hasCaption: z.boolean(), said: z.string().max(240) })).min(1).max(40),
    transcription: z.object({ provider: z.enum(["deepgram", "sarvam", "whisper"]), model: z.string().max(100), ms: latencyMs }).nullable(),
  }),
]);
type Reading = Extract<z.infer<typeof EventSchema>, { type: "succeeded" }>;

/** Hears from the worker. A repeated report changes nothing. `writeLater` goes on with the first good one. */
export async function receiveReferenceEvent(request: Request, { env, db }: AuthContext, writeLater?: (row: UserStyle, reading: Reading) => void): Promise<Response> {
  const event = await readWorkerEvent(request, env, EventSchema);
  const { jobId } = event;
  const row = await findStyleJob(db, jobId);
  if (!row) throw new HttpError(409, "stale_attempt");
  const saved = event.type === "failed"
    ? await finishUserStyle(db, jobId, { errorCode: event.errorCode })
    : await saveMeasures(db, jobId, event.measures, new Date(Date.now() + WRITING_MS));
  if (!saved) return Response.json({ outcome: "duplicate" });

  const { userId, projectId } = row;
  if (projectId) {
    const about = { userId, projectId, runId: (await findRun(db, userId, projectId))?.id ?? null, stage: "reference" as const };
    await recordWorkerTime(db, { ...about, attemptId: jobId, provider: "worker", latencyMs: event.latencyMs, errorCode: event.type === "failed" ? event.errorCode : null });
    // A part of that time. The project's own transcription is another stage.
    if (event.type === "succeeded" && event.transcription) {
      const { provider, model, ms } = event.transcription;
      await recordWorkerTime(db, { ...about, attemptId: crypto.randomUUID(), provider, model, latencyMs: ms });
    }
  }
  if (event.type === "succeeded") writeLater?.(row, event);
  return Response.json({ outcome: "recorded" });
}

type WriteContext = IngestContext & { chooseLlm: (model: string) => LlmProvider | null; /** For a project without a run. */ model: string; trace?: Tracer | null };

/** Has the style written, and keeps it with its stills. Never throws. What goes wrong is stored with the style. */
export async function writeStyle(context: WriteContext, row: UserStyle, reading: Reading): Promise<void> {
  const { db } = context;
  const { jobId } = reading;
  const fail = (errorCode: string) => finishUserStyle(db, jobId, { errorCode });
  try {
    const { userId, projectId } = row;
    if (!projectId) return void (await fail("reference_no_project"));
    const run = await findRun(db, userId, projectId);
    const llm = context.chooseLlm(run && run.model !== "none" ? run.model : context.model);
    if (!llm) return void (await fail("ai_not_configured"));
    if (!llm.canSee) return void (await fail("model_cannot_see"));
    const pictures = await readPictures(context.send ?? fetch, await presign(context.env, { method: "GET", key: framesKey(projectId, jobId), expiresInSeconds: 300 }));
    if (pictures?.length !== reading.frames.length) return void (await fail("reference_no_pictures"));

    const result = await requestStyle(llm, { rowId: row.id, frames: reading.frames, pictures, measures: reading.measures }, findStyleProblems);
    await recordRun({ ...context, llm }, { userId, projectId, ...(run ? { runId: run.id } : {}) }, llm, result.run, result.ok ? null : result.code);
    if (!result.ok) return void (await fail(result.code));
    const { style, guide, beats, stills } = result.value;
    const stillKeys = await keepStills(context, row, stills.map((index) => pictures[index]!));
    if (!(await finishUserStyle(db, jobId, { style, guide, beats, stillKeys }))) await removeObjects(context, stillKeys);
  } catch (error) {
    // The message could hold a signed URL.
    console.error(`a style could not be written (${error instanceof Error ? error.name : "unknown"})`);
    await fail("reference_failed").catch(() => undefined);
  }
}

/** Under a prefix that does not expire, with names that nobody can guess. */
async function keepStills({ env, send = fetch }: IngestContext, { userId, id }: UserStyle, stills: readonly LlmImage[]): Promise<string[]> {
  return Promise.all(
    stills.map(async ({ type, base64 }) => {
      const body = Buffer.from(base64, "base64");
      const key = userStillKey(userId, id);
      const url = await presignUpload(env, { key, contentType: type, contentLength: body.length });
      const response = await send(url, { method: "PUT", headers: { "content-type": type }, body, redirect: "manual", signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) });
      if (response.status !== 200) throw new Error("storage");
      return key;
    }),
  );
}

/** Storage also says yes if there was nothing. */
async function removeObjects({ env, send = fetch }: IngestContext, keys: readonly string[]): Promise<void> {
  const gone = await Promise.all(
    keys.map(async (key) => {
      const url = await presign(env, { method: "DELETE", key, expiresInSeconds: 60 });
      const response = await send(url, { method: "DELETE", redirect: "manual", signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS) }).catch(() => null);
      return response?.status === 204 || response?.status === 200;
    }),
  );
  if (gone.includes(false)) throw new HttpError(502, "storage_unavailable");
}

/** What the browser sees of a private style. */
export interface UserStyleView {
  id: string;
  /** What a project stores. */
  styleId: string;
  status: Exclude<UserStyle["status"], "uploading">;
  name: string | null;
  description: string | null;
  errorCode: string | null;
  /** A still of the reference. The address lasts an hour. */
  stillUrl: string | null;
}

export async function showUserStyles(request: Request, { env, db }: AuthContext): Promise<Response> {
  const { userId } = await requireAuth(request, env);
  await failOverdueStyles(db, userId);
  const styles = await Promise.all(
    (await listUserStyles(db, userId)).map(async ({ id, status, name, styleJson, errorCode, stillKeys }): Promise<UserStyleView> => ({
      id, styleId: ownStyleId(id), status: status as UserStyleView["status"], name, description: styleJson?.description ?? null, errorCode,
      stillUrl: stillKeys[0] ? await presign(env, { method: "GET", key: stillKeys[0], expiresInSeconds: STILL_URL_SECONDS }) : null,
    })),
  );
  return Response.json({ styles }, noStore);
}

/** Deletes a style with its stills and the reference video. Videos that use it keep their copy. */
export async function removeUserStyle(request: Request, style: string, context: IngestContext): Promise<Response> {
  const { env, db } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(style);
  const row = await findUserStyle(db, userId, id);
  if (!row) throw new HttpError(404, "not_found");
  // First the files. Without the row nobody could find them any more.
  await removeObjects(context, [...row.stillKeys, row.rawKey]);
  await deleteUserStyle(db, userId, id);
  return Response.json({ removed: true }, noStore);
}
