// Takes single frames out of a finished master, so that a model can see the
// raw footage before it plans (SPEC.md §7.8). The web app waits for the one
// file that this stores, as it does for stills, so there is no callback.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { FPS } from "@reelchemy/edl";
import { z } from "zod";
import { downloadStored } from "./download.ts";
import { derivedPrefix } from "./drawing.ts";
import type { WorkerEnv } from "./env.ts";
import { JobError } from "./job.ts";
import { runProcess, withJobDirectory } from "./process.ts";
import type { Job, JobHandler } from "./run.ts";
import type { StillsFile } from "./stills.ts";
import { uploadOnce } from "./upload.ts";

/** 20 for the storyboard and 6 for each part of a long video. */
const MAX_FRAMES = 60;
const MAX_FRAME = 300 * FPS;
const MAX_VIDEO_BYTES = 2_000_000_000;
const FRAME_TIMEOUT_MS = 30_000;

const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  masterUrl: z.url(),
  /** Of the master. */
  frames: z.array(z.int().min(0).max(MAX_FRAME)).min(1).max(MAX_FRAMES),
  /** The most pixels on the long side. */
  size: z.int().min(64).max(1_920),
  /** Signed for the key that framesKey returns. */
  outputUrl: z.url(),
});

export const framesKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/frames.json`;

/** Pictures as JPEG in base64, in the order of the frames. The master has a keyframe every half second, so jumping is quick. */
export async function takeFrames(
  { FFMPEG_PATH }: Pick<WorkerEnv, "FFMPEG_PATH">,
  masterFile: string,
  frames: readonly number[],
  size: number,
  directory: string,
  signal: AbortSignal,
): Promise<string[]> {
  const pictures: string[] = [];
  for (const [index, frame] of frames.entries()) {
    const file = path.join(directory, `frame-${index}.jpg`);
    await runProcess(
      FFMPEG_PATH,
      [
        // Half a frame early, so that rounding cannot give the next one.
        ...["-v", "error", "-nostdin", "-ss", (Math.max(0, frame - 0.5) / FPS).toFixed(4), "-i", `file:${masterFile}`],
        ...["-frames:v", "1", "-vf", `scale=w='min(${size},iw)':h='min(${size},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=pc`],
        ...["-q:v", "4", "-map_metadata", "-1", `file:${file}`],
      ],
      { signal, timeoutMs: FRAME_TIMEOUT_MS },
    );
    // FFmpeg ends well without a picture if the frame is after the end.
    pictures.push((await readFile(file)).toString("base64"));
  }
  return pictures;
}

export function createFramesHandler(env: WorkerEnv): JobHandler {
  return async (job: Job, { signal }) => {
    const input = InputSchema.safeParse(job).data;
    if (!input) throw new JobError("frames", "invalid_job");
    const { jobId, projectId, masterUrl, frames, size, outputUrl } = input;
    await withJobDirectory(async (directory) => {
      const master = path.join(directory, "master.mp4");
      await downloadStored(masterUrl, master, { allowedPrefix: derivedPrefix(env, projectId), maxBytes: MAX_VIDEO_BYTES, signal });
      const file = path.join(directory, "frames.json");
      const stills = await takeFrames(env, master, frames, size, directory, signal);
      await writeFile(file, JSON.stringify({ stills } satisfies StillsFile));
      await uploadOnce(env, file, { key: framesKey(projectId, jobId), url: outputUrl, contentType: "application/json" }, { signal });
    });
  };
}
