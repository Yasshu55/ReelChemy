// Stills of the raw footage for the storyboard and the plan (SPEC.md §7.8).
// They are made when an edit is planned and not when the video is read, so
// projects from before they existed get them too, and nothing has to be stored
// for longer than the plan takes. Without them the edit goes on.
import { type PlanContext, wantedKeyframes } from "@reelchemy/editorial";
import { findProject } from "../db/projects";
import type { IngestContext } from "./ingest";
import { URL_MARGIN_SECONDS } from "./ingest";
import type { LlmProvider } from "./llm";
import type { ShotPicture } from "./llm/director";
import { presign } from "./r2";
import { awaitPictures } from "./stills";
import { recordWorkerTime } from "./telemetry";

/** Pixels on the long side. */
const SIZE = 512;
/** Downloading a long master takes most of it. */
export const DEADLINE_SECONDS = 150;

/** Must match framesKey in the worker's frames.ts. A test compares them. */
export const framesKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/frames.json`;

/** One picture for each shot that a call will show. Empty if the model cannot see, or if it did not work. Never throws. */
export async function drawKeyframes(
  { env, db, send = fetch }: IngestContext,
  { userId, projectId, runId }: { userId: string; projectId: string; runId?: string },
  context: PlanContext,
  llm: LlmProvider,
): Promise<ShotPicture[]> {
  if (!llm.canSee) return [];
  const startedAt = Date.now();
  const jobId = crypto.randomUUID();
  let shown: ShotPicture[] = [];
  try {
    const wanted = wantedKeyframes(context);
    const project = await findProject(db, userId, projectId);
    if (!project?.playbackKey || wanted.length === 0) return [];
    const masterUrl = await presign(env, { method: "GET", key: project.playbackKey, expiresInSeconds: DEADLINE_SECONDS + URL_MARGIN_SECONDS });
    const pictures = await awaitPictures(
      { env, send },
      { kind: "frames", jobId, key: framesKey(projectId, jobId), seconds: DEADLINE_SECONDS, count: wanted.length, input: { projectId, masterUrl, frames: wanted.map(({ frame }) => frame), size: SIZE } },
    );
    shown = (pictures ?? []).map((image, index) => ({ shot: wanted[index]!, image }));
  } catch (error) {
    // The message could hold a signed URL.
    console.error(`no stills of the raw footage (${error instanceof Error ? error.name : "unknown"})`);
  }
  await recordWorkerTime(db, {
    userId, projectId, runId: runId ?? null, stage: "keyframes", attemptId: jobId, provider: "worker",
    latencyMs: Date.now() - startedAt, errorCode: shown.length > 0 ? null : "no_keyframes",
  });
  return shown;
}
