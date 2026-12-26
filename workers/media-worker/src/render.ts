// Exports one frozen edit as an MP4, SPEC.md §7.4. Draws the same composition
// as the Player, from the same files, with sound joined by the same code.
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { buildSchedule } from "@reelchemy/edl";
import { buildAudioTrack } from "@reelchemy/remotion/audio-track";
import { z } from "zod";
import { downloadStored } from "./download.ts";
import { checkDrawing, derivedPrefix, drawEdit, DrawingSchema, fetchDrawing, findOutlines } from "./drawing.ts";
import { checkExport, type ExportChecks } from "./export-checks.ts";
import { errorCode, JobError } from "./job.ts";
import { log } from "./log.ts";
import { runProcess, withJobDirectory } from "./process.ts";
import { CallbackError } from "./transport.ts";
import { uploadOnce } from "./upload.ts";
import type { WorkerEnv } from "./env.ts";
import type { Job, JobContext, JobHandler } from "./run.ts";

export { BUNDLE_DIRECTORY } from "./drawing.ts";
/** A minute of 48 kHz stereo is 11.5 MB. */
const MAX_AUDIO_BYTES = 80_000_000;
const PROBE_TIMEOUT_MS = 30_000;
const PROGRESS_INTERVAL_MS = 1_000;
/** The rest is for checking and storing the file. */
const RENDER_SHARE = 95;

/** What the web app sends, besides the fields local-server.ts checks. */
const InputSchema = DrawingSchema.extend({
  /** Signed reads of the files that ingest stored. */
  media: z.object({ masterUrl: z.url(), audioUrl: z.url() }),
  /** Signed for the key that exportKey returns. */
  outputUrl: z.url(),
});

/**
 * What the web app hears. Any number of "progress" may come before the first
 * "succeeded" or "failed", which is final.
 */
export type RenderEvent =
  | { type: "progress"; progressPct: number }
  | { type: "succeeded"; latencyMs: number; outputKey: string; bytes: number; frames: number; checks: ExportChecks }
  | { type: "failed"; latencyMs: number; errorCode: string };

export function exportKey(projectId: string, jobId: string) {
  return `derived/${projectId}/${jobId}/export.mp4`;
}

const OutputSchema = z.object({
  streams: z.tuple([
    z.object({
      codec_name: z.literal("h264"),
      pix_fmt: z.string(),
      width: z.int(),
      height: z.int(),
      r_frame_rate: z.string(),
      nb_read_packets: z.coerce.number(),
    }),
    z.object({ codec_name: z.literal("aac"), sample_rate: z.literal("48000") }),
  ]),
});

/** Never stores a video that is cut short or has the wrong format. */
async function checkOutput(
  env: Pick<WorkerEnv, "FFPROBE_PATH">,
  file: string,
  wanted: { width: number; height: number; fps: number; frames: number },
  signal: AbortSignal,
) {
  const text = await runProcess(
    env.FFPROBE_PATH,
    ["-v", "error", "-count_packets", "-show_streams", "-of", "json", `file:${file}`],
    { signal, timeoutMs: PROBE_TIMEOUT_MS },
  );
  const [video] = OutputSchema.safeParse(JSON.parse(text)).data?.streams ?? [];
  if (
    video?.pix_fmt !== "yuv420p" ||
    video.width !== wanted.width ||
    video.height !== wanted.height ||
    video.r_frame_rate !== `${wanted.fps}/1` ||
    video.nb_read_packets !== wanted.frames
  ) {
    throw new JobError("render", "bad_output");
  }
}

/**
 * Sends progress in order, one at a time and never backwards. A lost message
 * does not matter, except that 409 says that this attempt is over.
 */
function progressReporter(send: JobContext["send"], onOver: () => void) {
  let last = 0;
  let next = 0;
  let sending: Promise<void> | null = null;
  let sentAt = 0;
  const flush = () => {
    if (sending || next <= last || Date.now() - sentAt < PROGRESS_INTERVAL_MS) return;
    last = next;
    sentAt = Date.now();
    const event: RenderEvent = { type: "progress", progressPct: last };
    sending = send(event)
      .catch((error) => {
        if (error instanceof CallbackError && error.status === 409) onOver();
      })
      .finally(() => {
        sending = null;
      });
  };
  return {
    report(pct: number) {
      next = Math.max(next, Math.floor(pct));
      flush();
    },
    /** Wait for this before the final event. */
    settle: async () => {
      next = 0;
      await sending;
    },
  };
}

async function render(
  env: WorkerEnv,
  job: Job,
  { signal, report }: { signal: AbortSignal; report: (pct: number) => void },
) {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("render", "invalid_job");
  checkDrawing("render", input);
  const { jobId, projectId, edl, media, outputUrl } = input;
  const outputKey = exportKey(projectId, jobId);

  return withJobDirectory(async (directory) => {
    const source = path.join(directory, "audio.wav");
    const track = path.join(directory, "track.wav");
    const output = path.join(directory, "export.mp4");
    const [files] = await Promise.all([
      fetchDrawing(env, input, media.masterUrl, directory, signal),
      downloadStored(media.audioUrl, source, { allowedPrefix: derivedPrefix(env, projectId), maxBytes: MAX_AUDIO_BYTES, signal }),
    ]);
    await writeFile(track, buildAudioTrack(await readFile(source), edl.keepSegments));
    const { durationInFrames: frames } = buildSchedule(edl.keepSegments);
    log("render", `drawing ${frames} frames, ${edl.meta.width}x${edl.meta.height}`);
    const cutout = await findOutlines(env, edl, files.master, directory, signal);
    await drawEdit(env, edl, { ...files, track, cutout }, { output }, { directory, signal, onProgress: (share) => report(share * RENDER_SHARE) });

    log("render", "drawn, now checking and storing the video");
    await checkOutput(env, output, { ...edl.meta, frames }, signal);
    report(RENDER_SHARE + 1);
    const checks = await checkExport(env, output, edl, signal);
    report(RENDER_SHARE + 2);
    await uploadOnce(env, output, { key: outputKey, url: outputUrl, contentType: "video/mp4" }, { signal });
    return { outputKey, bytes: (await stat(output)).size, frames, checks };
  });
}

/**
 * The handler for createWorkerServer. Renders one video at a time, because each
 * uses the whole processor. It always tries to report an ending, and its
 * temporary files are already deleted when it does.
 */
export function createRenderHandler(env: WorkerEnv): JobHandler {
  let queue: Promise<unknown> = Promise.resolve();
  return (job, context) => {
    const work = async () => {
      const started = performance.now();
      const latencyMs = () => Math.round(performance.now() - started);
      const over = new AbortController();
      const signal = AbortSignal.any([context.signal, over.signal]);
      const progress = progressReporter(context.send, () => over.abort(new Error("over")));
      try {
        signal.throwIfAborted();
        progress.report(1);
        const result = await render(env, job, { signal, report: progress.report });
        signal.throwIfAborted();
        await progress.settle();
        const event: RenderEvent = { type: "succeeded", latencyMs: latencyMs(), ...result };
        await context.send(event).catch(() => {
          throw new JobError("render", "callback_failed");
        });
      } catch (error) {
        await progress.settle();
        // The web app has already closed this attempt.
        if (over.signal.aborted) throw error;
        const event: RenderEvent = {
          type: "failed",
          latencyMs: latencyMs(),
          errorCode: errorCode("render", error, context.signal),
        };
        await context.send(event);
        throw error;
      }
    };
    const result = queue.then(work);
    queue = result.catch(() => {});
    return result;
  };
}
