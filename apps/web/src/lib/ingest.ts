import {
  AnalysisSchema,
  compileInitialEdl,
  formatOf,
  SeenShotsSchema,
  TranscriptSchema,
} from "@reelchemy/edl";
import { z } from "zod";
import {
  completeAttempt,
  failAttempt,
  findAttempt,
  findProject,
  saveProviderJob,
  startAttempt,
} from "../db/projects";
import { findRunCut } from "../db/runs";
import { listRules } from "../db/style-rules";
import { findReadyStyle } from "../db/user-styles";
import { DEFAULT_STYLE, findStyle } from "../styles";
import { requireAuth } from "./auth";
import type { WebEnv } from "./env";
import { HttpError, readJson } from "./http";
import { count, log, seconds as inSeconds, short } from "./log";
import { requireOrigin } from "./origin";
import { presign } from "./r2";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { ownStyle } from "./style-rules";
import { recordWorkerTime } from "./telemetry";
import { readWorkerEvent } from "./webhook";
import { DispatchError, dispatchJob } from "./worker";

/** R2 deletes uploads and everything made from them after this. */
export const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** The worker may still be finishing when the deadline passes. */
export const URL_MARGIN_SECONDS = 5 * 60;
const STORAGE_TIMEOUT_MS = 10_000;

export interface IngestContext extends AuthContext {
  /** Tests replace this. */
  send?: typeof fetch;
}

/** The provider and mode stay as stored unless both are given. */
const StartSchema = z
  .strictObject({
    sttProvider: z.enum(["deepgram", "sarvam", "whisper"]),
    sttMode: z.enum(["default", "transcribe", "codemix", "translit", "verbatim"]),
  })
  .refine(({ sttProvider, sttMode }) =>
    sttProvider === "sarvam" || sttMode === "default",
  )
  .or(z.strictObject({}));

/** Must match outputKeys in the worker's ingest.ts. A test compares them. */
export function mediaKeys(projectId: string, jobId: string) {
  const folder = `derived/${projectId}/${jobId}`;
  return { playbackKey: `${folder}/master.mp4`, audioKey: `${folder}/audio.wav` };
}

export function parseProjectId(id: string): string {
  if (!z.uuid().safeParse(id).success) throw new HttpError(404, "not_found");
  return id;
}

/** Asks storage whether the upload arrived, and which version it is. */
export async function readUpload(
  env: WebEnv,
  key: string,
  expectedBytes: number,
  send: typeof fetch,
) {
  const url = await presign(env, { method: "HEAD", key, expiresInSeconds: 60 });
  let response: Response;
  try {
    response = await send(url, {
      method: "HEAD",
      redirect: "manual",
      signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS),
    });
  } catch {
    // The original error can contain the signed URL.
    throw new HttpError(502, "storage_unavailable");
  }
  if (response.status === 404) throw new HttpError(409, "upload_missing");
  const etag = response.headers.get("etag") ?? "";
  const uploadedAt = Date.parse(response.headers.get("last-modified") ?? "");
  if (response.status !== 200 || !/^"[\w-]+"$/.test(etag) || !uploadedAt) {
    throw new HttpError(502, "storage_unavailable");
  }
  if (Number(response.headers.get("content-length")) !== expectedBytes) {
    throw new HttpError(409, "upload_missing");
  }
  const mediaExpiresAt = new Date(uploadedAt + RETENTION_MS);
  if (mediaExpiresAt.getTime() <= Date.now()) {
    throw new HttpError(410, "media_expired");
  }
  return { etag, mediaExpiresAt };
}

/** Fails an attempt that ran out of time. Anyone reading the project may. */
export async function failIfOverdue(
  { env, db }: AuthContext,
  project: {
    status: string;
    ingestJobId: string | null;
    ingestDeadline: Date | null;
    expectedBytes: number;
  },
): Promise<boolean> {
  const { status, ingestJobId, ingestDeadline, expectedBytes } = project;
  if (status !== "ingesting" || !ingestJobId || !ingestDeadline) return false;
  if (ingestDeadline.getTime() > Date.now()) return false;
  const latencyMs = ingestSeconds(env, expectedBytes) * 1000;
  await failAttempt(db, ingestJobId, "ingest_deadline", latencyMs);
  return true;
}

const accepted = () =>
  Response.json(
    { status: "ingesting" },
    { status: 202, headers: { "cache-control": "no-store" } },
  );

const MAX_DEADLINE_SECONDS = 3_600;
const MIB = 1_048_576;
/** The setting is for files up to 100 MiB. Larger ones get more time. */
export const ingestSeconds = ({ INGEST_DEADLINE_SECONDS: base }: AuthContext["env"], bytes: number) =>
  Math.min(MAX_DEADLINE_SECONDS, base + Math.ceil(4 * Math.max(0, bytes / MIB - 100)));

/** Starts processing an upload, or a new attempt after a failure. */
export async function startIngest(
  request: Request,
  projectId: string,
  { env, db, send = fetch }: IngestContext,
): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(projectId);
  const choice = await readJson(request, StartSchema);
  await takeToken(db, `ingest:${userId}`, 20);

  const project = await findProject(db, userId, id);
  if (!project) throw new HttpError(404, "not_found");
  if (project.status === "ready") throw new HttpError(409, "already_ready");
  const overdue = await failIfOverdue({ env, db }, project);
  // A second click is not an error. The first one's job goes on.
  if (project.status === "ingesting" && !overdue) return accepted();

  const { rawVideoKey, expectedBytes } = project;
  const { etag, mediaExpiresAt } = await readUpload(
    env,
    rawVideoKey,
    expectedBytes,
    send,
  );
  const jobId = crypto.randomUUID();
  const started = Date.now();
  const seconds = ingestSeconds(env, expectedBytes);
  const deadline = new Date(started + seconds * 1000);
  const { sttProvider, sttMode } = { ...project, ...choice };
  const attempt = await startAttempt(db, userId, id, {
    jobId,
    deadline,
    etag,
    bytes: expectedBytes,
    mediaExpiresAt,
    sttProvider,
    sttMode,
  });
  if (!attempt) return accepted();
  log("ingest", `${short(id)}: upload of ${(expectedBytes / 1_000_000).toFixed(1)} MB received, speech to text by ${sttProvider}`);

  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const { playbackKey, audioKey } = mediaKeys(id, jobId);
  // The size is not known yet. The condition makes each object write-once.
  const signOutput = (key: string, contentType: string) =>
    presign(env, {
      method: "PUT",
      key,
      expiresInSeconds,
      headers: { "content-type": contentType, "if-none-match": "*" },
    });
  const [url, masterUrl, audioUrl] = await Promise.all([
    presign(env, {
      method: "GET",
      key: rawVideoKey,
      expiresInSeconds,
      headers: { "if-match": etag },
    }),
    signOutput(playbackKey, "video/mp4"),
    signOutput(audioKey, "audio/wav"),
  ]);
  try {
    await dispatchJob(
      env,
      {
        kind: "ingest",
        jobId,
        deadline,
        input: {
          projectId: id,
          source: { url, etag, bytes: expectedBytes },
          outputs: { masterUrl, audioUrl },
          stt: {
            provider: sttProvider,
            mode: sttMode,
            batchId: attempt.providerJobId,
          },
        },
      },
      send,
    );
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await failAttempt(db, jobId, `ingest_${error.code}`, Date.now() - started);
    throw new HttpError(502, error.code);
  }
  return accepted();
}

const latencyMs = z.int().nonnegative().max(2_147_483_647);
/** IngestEvent in the worker's ingest.ts. */
const EventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("batch"),
    jobId: z.uuid(),
    batchId: z.string().regex(/^[\w-]{1,100}$/),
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
    /** The part of it for the transcription. A worker from before 2026-12-26 does not say. */
    transcribeMs: latencyMs.optional(),
    durationMs: z.int(),
    picture: z.object({ width: z.int().positive().max(8_192), height: z.int().positive().max(8_192) }),
    shots: SeenShotsSchema,
    playbackKey: z.string(),
    audioKey: z.string(),
    analysis: AnalysisSchema,
    transcript: TranscriptSchema,
    transcriptRaw: z.unknown(),
  }),
]);

/**
 * Hears from the worker. A repeated ending is fine and changes nothing. 409
 * tells the worker that its attempt is over, and stops it before it pays.
 */
export async function receiveIngestEvent(
  request: Request,
  { env, db }: AuthContext,
  /** Called once the project is ready. */
  goOn?: (projectId: string) => void,
): Promise<Response> {
  const event = await readWorkerEvent(request, env, EventSchema);
  const { jobId } = event;
  const stale = () => new HttpError(409, "stale_attempt");
  const done = (outcome: string) => {
    if (outcome === "stale") throw stale();
    return Response.json({ outcome });
  };

  if (event.type === "batch") {
    if (!(await saveProviderJob(db, jobId, event.batchId))) throw stale();
    return done("recorded");
  }
  if (event.type === "failed") {
    return done(await failAttempt(db, jobId, event.errorCode, event.latencyMs));
  }

  const project = await findAttempt(db, jobId);
  if (!project) throw stale();
  const { analysis, transcript, playbackKey, audioKey, picture, shots } = event;
  const keys = mediaKeys(project.id, jobId);
  if (
    playbackKey !== keys.playbackKey ||
    audioKey !== keys.audioKey ||
    transcript.provider !== project.sttProvider ||
    analysis.sourceDurationMs !== event.durationMs
  ) {
    throw new HttpError(400, "invalid_event");
  }
  // Without a run there was no choice, for example after an upload by script.
  const { pace, format, style } = (await findRunCut(db, project.id)) ?? { pace: "gentle", format: "auto", style: DEFAULT_STYLE };
  const chosen = findStyle(style) ?? (await findReadyStyle(db, project.userId, style))?.styleJson ?? findStyle(DEFAULT_STYLE);
  const rules = await listRules(db, project.userId);
  let edl;
  try {
    edl = compileInitialEdl(transcript.words, analysis, pace, { format: format === "auto" ? formatOf(picture) : format, picture, shots, style: chosen && ownStyle(chosen, rules) });
  } catch {
    throw new HttpError(400, "invalid_event");
  }
  const outcome = await completeAttempt(db, jobId, {
    ...keys,
    latencyMs: event.latencyMs,
    analysis,
    transcript,
    transcriptRaw: event.transcriptRaw,
    edl,
  });
  if (outcome === "recorded") {
    log("ingest", `${short(project.id)}: ready after ${inSeconds(event.latencyMs)}, ${count(transcript.words.length, "word")} from ${transcript.provider}, ${count(shots.length, "shot")}`);
    goOn?.(project.id);
    if (event.transcribeMs !== undefined) {
      await recordWorkerTime(db, {
        stage: "transcription", projectId: project.id, userId: project.userId, attemptId: jobId,
        provider: transcript.provider, model: transcript.model, latencyMs: event.transcribeMs,
      });
    }
  }
  return done(outcome);
}
