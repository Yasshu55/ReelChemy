// Draws some frames of an edit before it is saved, so that a model can look at
// them (SPEC.md §7.8). The web app waits for the one file that this stores, so
// there is no callback. Without the file it goes on without a look.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_CUTOUT_FRAMES } from "@reelchemy/edl";
import { z } from "zod";
import { checkDrawing, drawEdit, DrawingSchema, fetchDrawing, findOutlines } from "./drawing.ts";
import type { WorkerEnv } from "./env.ts";
import { JobError } from "./job.ts";
import { withJobDirectory } from "./process.ts";
import type { Job, JobHandler } from "./run.ts";
import { uploadOnce } from "./upload.ts";

const MAX_STILLS = 40;
const InputSchema = DrawingSchema.extend({
  masterUrl: z.url(),
  frames: z.array(z.int().min(0).max(MAX_CUTOUT_FRAMES * 100)).min(1).max(MAX_STILLS),
  /** Signed for the key that stillsKey returns. */
  outputUrl: z.url(),
});

/** What the file holds. */
export interface StillsFile {
  /** JPEG as base64, in the order of the frames that were asked for. */
  stills: string[];
}

export const stillsKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/stills.json`;

async function make(env: WorkerEnv, job: Job, signal: AbortSignal): Promise<void> {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("stills", "invalid_job");
  checkDrawing("stills", input);
  const { jobId, projectId, edl, frames, masterUrl, outputUrl } = input;
  await withJobDirectory(async (directory) => {
    const files = await fetchDrawing(env, input, masterUrl, directory, signal);
    // Only the outlines that these frames need.
    const cutout = await findOutlines(env, edl, files.master, directory, signal, ({ startFrame, endFrame }) => frames.some((frame) => frame >= startFrame && frame < endFrame));
    const fileOf = (index: number) => path.join(directory, `still-${index}.jpg`);
    await drawEdit(env, edl, { ...files, cutout }, { output: directory, stills: frames.map((frame, index) => ({ frame, file: fileOf(index) })) }, { directory, signal, onProgress: () => undefined });
    const stills = await Promise.all(frames.map(async (_, index) => (await readFile(fileOf(index))).toString("base64")));
    const file = path.join(directory, "stills.json");
    await writeFile(file, JSON.stringify({ stills } satisfies StillsFile));
    await uploadOnce(env, file, { key: stillsKey(projectId, jobId), url: outputUrl, contentType: "application/json" }, { signal });
  });
}

/** One at a time, because each uses the whole processor. */
export function createStillsHandler(env: WorkerEnv): JobHandler {
  let queue: Promise<unknown> = Promise.resolve();
  return (job, { signal }) => {
    const result = queue.then(() => {
      signal.throwIfAborted();
      return make(env, job, signal);
    });
    queue = result.catch(() => undefined);
    return result;
  };
}
