// Finds the outlines for the preview in the editor (SPEC.md §7.7). An export
// makes its own, in the same way.
import path from "node:path";
import { type CutoutPart, MAX_CUTOUT_FRAMES, ViewSchema } from "@reelchemy/edl";
import { z } from "zod";
import { downloadStored } from "../download.ts";
import type { WorkerEnv } from "../env.ts";
import { errorCode, JobError } from "../job.ts";
import { withJobDirectory } from "../process.ts";
import type { Job, JobHandler } from "../run.ts";
import { uploadOnce } from "../upload.ts";
import { cutOut } from "./index.ts";

const MAX_VIDEO_BYTES = 2_000_000_000;

/** What the web app sends, besides the fields local-server.ts checks. */
const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  masterUrl: z.url(),
  picture: z.object({ width: z.int().positive(), height: z.int().positive() }),
  views: z.array(ViewSchema).min(1),
  stretches: z
    .array(z.object({ startFrame: z.int().min(0), endFrame: z.int().positive() }).refine(({ startFrame, endFrame }) => endFrame > startFrame))
    .min(1)
    .max(100)
    .refine((all) => all.reduce((sum, { startFrame, endFrame }) => sum + endFrame - startFrame, 0) <= MAX_CUTOUT_FRAMES),
  /** Signed for the key that cutoutKey returns. */
  outputUrl: z.url(),
});

/** What the web app hears. The first event is final. */
export type CutoutEvent =
  | { type: "succeeded"; latencyMs: number; outputKey: string; parts: CutoutPart[] }
  | { type: "failed"; latencyMs: number; errorCode: string };

export const cutoutKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/cutout.mp4`;

async function make(env: WorkerEnv, job: Job, signal: AbortSignal) {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("cutout", "invalid_job");
  const { jobId, projectId, masterUrl, picture, views, stretches, outputUrl } = input;
  const outputKey = cutoutKey(projectId, jobId);
  const allowedPrefix = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/derived/${projectId}/`;
  return withJobDirectory(async (directory) => {
    const masterFile = path.join(directory, "master.mp4");
    await downloadStored(masterUrl, masterFile, { allowedPrefix, maxBytes: MAX_VIDEO_BYTES, signal });
    const cutout = await cutOut(env, { masterFile, picture }, { stretches, views }, directory, { signal });
    if (!cutout) throw new JobError("cutout", "nobody_there");
    await uploadOnce(env, cutout.file, { key: outputKey, url: outputUrl, contentType: "video/mp4" }, { signal });
    return { outputKey, parts: cutout.parts };
  });
}

/** The handler for createWorkerServer. One at a time, because each uses most of the processor. */
export function createCutoutHandler(env: WorkerEnv): JobHandler {
  let queue: Promise<unknown> = Promise.resolve();
  return (job, { signal, send }) => {
    const work = async () => {
      const started = performance.now();
      const latencyMs = () => Math.round(performance.now() - started);
      try {
        signal.throwIfAborted();
        const result = await make(env, job, signal);
        signal.throwIfAborted();
        const event: CutoutEvent = { type: "succeeded", latencyMs: latencyMs(), ...result };
        await send(event).catch(() => {
          throw new JobError("cutout", "callback_failed");
        });
      } catch (error) {
        const event: CutoutEvent = { type: "failed", latencyMs: latencyMs(), errorCode: errorCode("cutout", error, signal) };
        await send(event);
        throw error;
      }
    };
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
}
