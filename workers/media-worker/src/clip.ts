// Fetches one clip or photo from a public library and makes it fit the video:
// silent H.264, 30 frames a second, 1.5 to 4 s long and of bounded size (SPEC.md §6.8).
import path from "node:path";
import { z } from "zod";
import { downloadPublic } from "./download.ts";
import { JobError } from "./job.ts";
import { runProcess } from "./process.ts";
import type { WorkerEnv } from "./env.ts";

/** Must match STOCK_HOSTS in the web app's stock.ts. */
export const STOCK_HOSTS = ["upload.wikimedia.org", "thumb.wikimedia.org"];
const MAX_CLIP_BYTES = 150_000_000;
/** A longer scene plays it again from its start. */
const MAX_SECONDS = 4;
const MIN_FRAMES = 45;
/** What Wikimedia keeps videos in. Nothing else is opened. */
const FORMATS = "matroska,webm,ogg";
/** Enough to fill the width or the height of the video. */
const MAX_SIDE = 1_920;
const TRANSCODE_TIMEOUT_MS = 120_000;
const PROBE_TIMEOUT_MS = 30_000;

export const downloadStock = (url: string, destination: string, userAgent: string, maxBytes: number | null, signal: AbortSignal) =>
  downloadPublic(url, destination, { hosts: STOCK_HOSTS, userAgent, maxBytes: maxBytes ?? MAX_CLIP_BYTES, signal });

const ProbeSchema = z.object({
  streams: z.tuple([z.object({ codec_name: z.literal("h264"), width: z.int().positive(), height: z.int().positive(), nb_read_packets: z.coerce.number().int().min(MIN_FRAMES) })]),
});

const LengthSchema = z.object({ format: z.object({ duration: z.coerce.number().positive() }) });

/**
 * Where to start in a long file. From its middle: Wikimedia takes its still
 * from there, so the model has seen exactly this part, and a title or a slate
 * at the start is left out.
 */
export const startOf = (seconds: number) => Math.max(0, (seconds - MAX_SECONDS) / 2);

/** @returns what the new file really is */
export async function normalizeClip(
  env: Pick<WorkerEnv, "FFMPEG_PATH" | "FFPROBE_PATH">,
  source: string,
  directory: string,
  signal: AbortSignal,
): Promise<{ file: string; width: number; height: number; durationMs: number }> {
  const file = path.join(directory, "clip.mp4");
  const scale = `scale=w='min(${MAX_SIDE},iw)':h='min(${MAX_SIDE},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2`;
  const only = ["-protocol_whitelist", "file", "-format_whitelist", FORMATS];
  const about = await runProcess(env.FFPROBE_PATH, ["-v", "error", ...only, "-show_format", "-of", "json", `file:${source}`], { signal, timeoutMs: PROBE_TIMEOUT_MS });
  // A file that does not say how long it is starts at its start.
  const seconds = LengthSchema.safeParse(JSON.parse(about)).data?.format.duration ?? 0;
  await runProcess(
    env.FFMPEG_PATH,
    [
      ...["-v", "error", "-nostdin", ...only],
      ...["-ss", startOf(seconds).toFixed(3), "-t", String(MAX_SECONDS), "-i", `file:${source}`],
      ...["-map", "0:v:0", "-an", "-sn", "-dn", "-map_metadata", "-1"],
      ...["-vf", `${scale},fps=30,format=yuv420p,setsar=1`],
      // Many whole frames, because an export jumps to each one.
      ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "15", "-bf", "0"],
      ...["-movflags", "+faststart", "-f", "mp4", `file:${file}`],
    ],
    { signal, timeoutMs: TRANSCODE_TIMEOUT_MS },
  );
  const text = await runProcess(
    env.FFPROBE_PATH,
    ["-v", "error", "-count_packets", "-show_streams", "-of", "json", `file:${file}`],
    { signal, timeoutMs: PROBE_TIMEOUT_MS },
  );
  const [video] = ProbeSchema.safeParse(JSON.parse(text)).data?.streams ?? [];
  if (!video) throw new JobError("asset", "bad_output");
  return { file, width: video.width, height: video.height, durationMs: Math.round((video.nb_read_packets * 1_000) / 30) };
}
