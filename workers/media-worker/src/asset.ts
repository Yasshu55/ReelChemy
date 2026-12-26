// Turns an uploaded picture into the one file that the editor and the export
// draw, SPEC.md §7.7: upright, of bounded size and without what a camera wrote
// into it, such as the place. Clips and music have a file of their own.
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { downloadStock, normalizeClip } from "./clip.ts";
import { downloadSource, rawStoragePrefix } from "./download.ts";
import { errorCode, JobError } from "./job.ts";
import { MAX_MUSIC_BYTES, MUSIC_TYPES, type MusicType, normalizeMusic } from "./music.ts";
import { type PictureInfo, PictureError, type PictureType, readPicture } from "./picture.ts";
import { log, megabytes, seconds } from "./log.ts";
import { ProcessError, runProcess, withJobDirectory } from "./process.ts";
import { uploadOnce } from "./upload.ts";
import type { WorkerEnv } from "./env.ts";
import type { Job, JobHandler } from "./run.ts";

const MAX_BYTES = 10_485_760;
/** Twice the width of the video, for a picture that is shown up close. */
const MAX_OUTPUT_SIDE = 2_160;
const DECODE_TIMEOUT_MS = 60_000;

/** What the web app sends, besides the fields local-server.ts checks. */
const shared = {
  jobId: z.uuid(),
  projectId: z.uuid(),
  assetId: z.uuid(),
  /** Signed for the key that pictureKey returns. */
  outputUrl: z.url(),
};
const InputSchema = z.union([
  z.object({
    ...shared,
    contentType: z.enum(["image/png", "image/jpeg"]),
    source: z.object({ url: z.url(), etag: z.string(), bytes: z.int().max(MAX_BYTES) }),
  }),
  z.object({
    ...shared,
    contentType: z.enum(MUSIC_TYPES),
    source: z.object({ url: z.url(), etag: z.string(), bytes: z.int().max(MAX_MUSIC_BYTES) }),
  }),
  /** From a public library. */
  z.object({
    ...shared,
    contentType: z.enum(["image/png", "image/jpeg", "video/mp4"]),
    stockUrl: z.url(),
    /** Names the app and a contact, as the search did. Wikimedia asks for it. */
    userAgent: z.string().max(300).regex(/^ReelChemy\/[\d.]+ \([\x21-\x7e]+\)$/),
  }),
]);

/** What the web app hears. The first event is final. */
export type AssetEvent =
  | { type: "succeeded"; latencyMs: number; normalizedKey: string; width: number | null; height: number | null; durationMs: number | null; bytes: number }
  | { type: "failed"; latencyMs: number; errorCode: string };

const isMusic = (type: string): type is MusicType => (MUSIC_TYPES as readonly string[]).includes(type);

/** Each attempt has its own key, so a retry never touches an earlier file. */
export function pictureKey(projectId: string, jobId: string, type: PictureType | "video/mp4" | MusicType) {
  if (isMusic(type)) return `derived/${projectId}/${jobId}/music.m4a`;
  if (type === "video/mp4") return `derived/${projectId}/${jobId}/clip.mp4`;
  return `derived/${projectId}/${jobId}/picture.${type === "image/png" ? "png" : "jpg"}`;
}

/** FFmpeg filters that undo each way of holding a camera. */
const UPRIGHT: Record<number, string[]> = {
  2: ["hflip"],
  3: ["hflip", "vflip"],
  4: ["vflip"],
  5: ["transpose=0"],
  6: ["transpose=1"],
  7: ["transpose=3"],
  8: ["transpose=2"],
};

/** @returns the size of the new file */
export async function normalizePicture(
  env: Pick<WorkerEnv, "FFMPEG_PATH">,
  { type, width, height, orientation }: PictureInfo,
  source: string,
  output: string,
  signal: AbortSignal,
): Promise<{ width: number; height: number }> {
  const scale = Math.min(1, MAX_OUTPUT_SIDE / Math.max(width, height));
  const [across, down] = [width, height].map((side) => Math.max(1, Math.round(side * scale))) as [number, number];
  const isPng = type === "image/png";
  const demuxer = isPng ? "png_pipe" : "jpeg_pipe";
  const filters = [
    `scale=${across}:${down}:flags=lanczos`,
    ...(UPRIGHT[orientation] ?? []),
    // Color profiles and other notes travel as side data.
    "sidedata=mode=delete",
    isPng ? "format=rgba" : "format=yuvj444p",
  ];
  await runProcess(
    env.FFMPEG_PATH,
    [
      ...["-v", "error", "-nostdin", "-protocol_whitelist", "file", "-format_whitelist", demuxer],
      // The rotation is applied here, once, whatever the decoder thinks of it.
      ...["-noautorotate", "-f", demuxer, "-i", `file:${source}`],
      ...["-map", "0:v:0", "-frames:v", "1", "-vf", filters.join(",")],
      ...["-map_metadata", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact"],
      ...(isPng ? ["-c:v", "png"] : ["-c:v", "mjpeg", "-q:v", "2"]),
      ...["-f", "image2", "-update", "1", `file:${output}`],
    ],
    { signal, timeoutMs: DECODE_TIMEOUT_MS },
  ).catch((error: unknown) => {
    // A timeout, abort or missing program is not the file's fault.
    throw error instanceof ProcessError && error.code === "failed" ? new PictureError("damaged") : error;
  });
  const made = readPicture(await readFile(output));
  const wanted = orientation >= 5 ? { width: down, height: across } : { width: across, height: down };
  if (made.width !== wanted.width || made.height !== wanted.height) throw new JobError("asset", "bad_output");
  return wanted;
}

async function process(env: WorkerEnv, job: Job, signal: AbortSignal) {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("asset", "invalid_job");
  const { jobId, projectId, assetId, contentType, outputUrl } = input;
  // A job may read only its own picture.
  if ("source" in input && !new URL(input.source.url).pathname.includes(`/${projectId}/${assetId}.`)) {
    throw new JobError("asset", "invalid_job");
  }
  const normalizedKey = pictureKey(projectId, jobId, contentType);
  return withJobDirectory(async (directory) => {
    const file = path.join(directory, "source");
    const output = path.join(directory, "picture");
    if ("source" in input) await downloadSource(input.source, file, { allowedPrefix: rawStoragePrefix(env), signal });
    else {
      const startedAt = Date.now();
      log("clip", `downloading a ${contentType === "video/mp4" ? "video" : "photo"} from Wikimedia`);
      await downloadStock(input.stockUrl, file, input.userAgent, contentType === "video/mp4" ? null : MAX_BYTES, signal);
      log("clip", `got ${megabytes((await stat(file)).size)} in ${seconds(Date.now() - startedAt)}, now fitting it to the video`);
    }
    if (isMusic(contentType)) {
      const { file: made, durationMs } = await normalizeMusic(env, contentType, file, directory, signal);
      await uploadOnce(env, made, { key: normalizedKey, url: outputUrl, contentType: "audio/mp4" }, { signal });
      return { normalizedKey, width: null, height: null, durationMs, bytes: (await stat(made)).size };
    }
    if (contentType === "video/mp4") {
      const { file: made, ...clip } = await normalizeClip(env, file, directory, signal);
      await uploadOnce(env, made, { key: normalizedKey, url: outputUrl, contentType }, { signal });
      return { normalizedKey, ...clip, bytes: (await stat(made)).size };
    }
    const info = readPicture(await readFile(file));
    // The key and the signature of the output are for the type it claimed.
    if (info.type !== contentType) throw new PictureError("unsupported");
    const size = await normalizePicture(env, info, file, output, signal);
    await uploadOnce(env, output, { key: normalizedKey, url: outputUrl, contentType }, { signal });
    return { normalizedKey, ...size, durationMs: null, bytes: (await stat(output)).size };
  });
}

/** The handler for createWorkerServer. It always tries to report an ending. */
export function createAssetHandler(env: WorkerEnv): JobHandler {
  return async (job, { signal, send }) => {
    const started = performance.now();
    const latencyMs = () => Math.round(performance.now() - started);
    try {
      const result = await process(env, job, signal);
      signal.throwIfAborted();
      const event: AssetEvent = { type: "succeeded", latencyMs: latencyMs(), ...result };
      await send(event).catch(() => {
        throw new JobError("asset", "callback_failed");
      });
    } catch (error) {
      const event: AssetEvent = { type: "failed", latencyMs: latencyMs(), errorCode: errorCode("asset", error, signal) };
      await send(event);
      throw error;
    }
  };
}
