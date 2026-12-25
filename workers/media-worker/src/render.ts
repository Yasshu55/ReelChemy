// Exports one frozen edit as an MP4, SPEC.md §7.4. Draws the same composition
// as the Player, from the same files, with sound joined by the same code.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { buildSchedule, type EdlV1, EdlV1Schema, giantStretches, limitStretches, usedAssets } from "@reelchemy/edl";
import { buildAudioTrack } from "@reelchemy/remotion/audio-track";
import { z } from "zod";
import { cutOut } from "./cutout/index.ts";
import { downloadStored, DownloadError } from "./download.ts";
import { errorCode, JobError } from "./job.ts";
import { childEnvironment, runProcess, withJobDirectory } from "./process.ts";
import { CallbackError } from "./transport.ts";
import { uploadOnce } from "./upload.ts";
import type { DrawJob } from "./draw.ts";
import type { WorkerEnv } from "./env.ts";
import type { Job, JobContext, JobHandler } from "./run.ts";

/** Made by scripts/bundle.ts. */
export const BUNDLE_DIRECTORY = path.resolve(import.meta.dirname, "../build/composition");
const MAX_VIDEO_BYTES = 2_000_000_000;
/** A minute of 48 kHz stereo is 11.5 MB. */
const MAX_AUDIO_BYTES = 80_000_000;
/** A normalized picture. Far more than one needs. */
const MAX_PICTURE_BYTES = 40_000_000;
const PROBE_TIMEOUT_MS = 30_000;
const STOP_GRACE_MS = 10_000;
const PROGRESS_INTERVAL_MS = 1_000;
/** The rest is for checking and storing the file. */
const RENDER_SHARE = 95;

/** What the web app sends, besides the fields local-server.ts checks. */
const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  /** The frozen edit. Later changes in the editor do not reach it. */
  edl: EdlV1Schema,
  /** Signed reads of the files that ingest stored. */
  media: z.object({ masterUrl: z.url(), audioUrl: z.url() }),
  /** The pictures that the scenes of this edit show. */
  assets: z
    .array(
      z.object({
        assetId: z.uuid(),
        url: z.url(),
        bytes: z.int().positive().max(MAX_PICTURE_BYTES),
        contentType: z.enum(["image/png", "image/jpeg", "video/mp4"]),
        width: z.int().positive(),
        height: z.int().positive(),
        /** Only for clips. */
        durationMs: z.int().positive().nullable().default(null),
      }),
    )
    .max(80)
    .default([]),
  /** Signed for the key that exportKey returns. */
  outputUrl: z.url(),
});

/**
 * What the web app hears. Any number of "progress" may come before the first
 * "succeeded" or "failed", which is final.
 */
export type RenderEvent =
  | { type: "progress"; progressPct: number }
  | { type: "succeeded"; latencyMs: number; outputKey: string; bytes: number; frames: number }
  | { type: "failed"; latencyMs: number; errorCode: string };

export function exportKey(projectId: string, jobId: string) {
  return `derived/${projectId}/${jobId}/export.mp4`;
}

/**
 * Serves the job's own files to the renderer, which reads only http addresses.
 * Listens on loopback, under a path that nobody else can guess.
 */
async function withFileServer<T>(
  files: Record<string, { file: string; type: string }>,
  work: (urlOf: (name: string) => string) => Promise<T>,
): Promise<T> {
  const secret = randomUUID();
  const server = createServer((request, response) => {
    const [, given, name = ""] = (request.url ?? "").split("/");
    const found = given === secret && Object.hasOwn(files, name) ? files[name] : undefined;
    if (!found) {
      response.writeHead(404).end();
      return;
    }
    stat(found.file).then(
      ({ size }) => {
        response.writeHead(200, {
          "content-type": found.type,
          "content-length": size,
          "access-control-allow-origin": "*",
        });
        if (request.method === "HEAD") response.end();
        else createReadStream(found.file).on("error", () => response.destroy()).pipe(response);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  try {
    return await work((name) => `http://127.0.0.1:${port}/${secret}/${name}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** Draws the video into a file. Settles only after the drawing process ended. */
function draw(
  job: DrawJob,
  { directory, signal, onProgress }: { directory: string; signal: AbortSignal; onProgress: (share: number) => void },
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.execPath, [path.join(import.meta.dirname, "draw.ts")], {
      env: { ...childEnvironment(), TEMP: directory, TMP: directory, TMPDIR: directory },
      shell: false,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (child.connected) child.disconnect();
      // Time to close the browser, which would outlive a killed parent.
      timer ??= setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    };
    signal.addEventListener("abort", stop, { once: true });
    const settle = (code: number | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new JobError("render", "draw_failed"));
    };
    child.on("message", (share) => onProgress(Number(share)));
    child.on("error", () => child.pid === undefined && settle(null));
    child.on("exit", settle);
    child.send(job, () => {});
  });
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

/** The people in the scenes with giant words. Without them the words stay in front. */
async function findOutlines(env: WorkerEnv, edl: EdlV1, masterFile: string, directory: string, signal: AbortSignal) {
  const stretches = limitStretches(giantStretches(edl));
  const { views, meta: { picture } } = edl;
  if (stretches.length === 0 || !views || !picture) return null;
  try {
    return await cutOut(env, { masterFile, picture }, { stretches, views }, directory, { signal });
  } catch (error) {
    signal.throwIfAborted();
    console.warn(`outlines were not found: ${errorCode("render", error, signal)}`);
    return null;
  }
}

async function render(
  env: WorkerEnv,
  job: Job,
  { signal, report }: { signal: AbortSignal; report: (pct: number) => void },
) {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("render", "invalid_job");
  const { jobId, projectId, edl, media, assets, outputUrl } = input;
  // Never leaves a scene out without saying so.
  const given = new Set(assets.map(({ assetId }) => assetId));
  if (usedAssets(edl).some(({ assetId }) => !given.has(assetId))) throw new JobError("render", "asset_missing");
  if (!existsSync(path.join(BUNDLE_DIRECTORY, "index.html"))) {
    throw new JobError("render", "no_bundle");
  }
  const outputKey = exportKey(projectId, jobId);
  const allowedPrefix = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/derived/${projectId}/`;

  return withJobDirectory(async (directory) => {
    const master = path.join(directory, "master.mp4");
    const source = path.join(directory, "audio.wav");
    const track = path.join(directory, "track.wav");
    const output = path.join(directory, "export.mp4");
    const pictures = assets.map((asset) => ({ ...asset, file: path.join(directory, `picture-${asset.assetId}`) }));
    await Promise.all([
      downloadStored(media.masterUrl, master, { allowedPrefix, maxBytes: MAX_VIDEO_BYTES, signal }),
      downloadStored(media.audioUrl, source, { allowedPrefix, maxBytes: MAX_AUDIO_BYTES, signal }),
      ...pictures.map(async ({ url, file, bytes }) => {
        await downloadStored(url, file, { allowedPrefix, maxBytes: bytes, signal });
        if ((await stat(file)).size !== bytes) throw new DownloadError("size_mismatch");
      }),
    ]);
    await writeFile(track, buildAudioTrack(await readFile(source), edl.keepSegments));
    const cutout = await findOutlines(env, edl, master, directory, signal);

    await withFileServer(
      {
        "master.mp4": { file: master, type: "video/mp4" },
        "track.wav": { file: track, type: "audio/wav" },
        ...(cutout ? { "cutout.mp4": { file: cutout.file, type: "video/mp4" } } : {}),
        ...Object.fromEntries(pictures.map(({ assetId, file, contentType }) => [assetId, { file, type: contentType }])),
      },
      (urlOf) =>
        draw(
          {
            bundle: BUNDLE_DIRECTORY,
            browser: env.RENDER_BROWSER_PATH ?? null,
            concurrency: env.RENDER_CONCURRENCY ?? null,
            props: {
              edl,
              videoUrl: urlOf("master.mp4"),
              audioUrl: urlOf("track.wav"),
              cutouts: cutout ? [{ url: urlOf("cutout.mp4"), parts: cutout.parts }] : [],
              assets: Object.fromEntries(
                pictures.map(({ assetId, width, height, durationMs }) => [
                  assetId,
                  { url: urlOf(assetId), width, height, ...(durationMs === null ? {} : { durationMs }) },
                ]),
              ),
            },
            output,
          },
          { directory, signal, onProgress: (share) => report(share * RENDER_SHARE) },
        ),
    );

    const { durationInFrames: frames } = buildSchedule(edl.keepSegments);
    await checkOutput(env, output, { ...edl.meta, frames }, signal);
    report(RENDER_SHARE + 2);
    await uploadOnce(env, output, { key: outputKey, url: outputUrl, contentType: "video/mp4" }, { signal });
    return { outputKey, bytes: (await stat(output)).size, frames };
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
