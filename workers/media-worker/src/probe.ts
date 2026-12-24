// Decides whether an uploaded file is safe and short enough to process. It
// trusts decoded frames, not what the file says about itself. Run it before
// any paid transcription.
import { z } from "zod";
import { ProcessError, runProcess } from "./process.ts";
import type { WorkerEnv } from "./env.ts";

const MAX_DURATION_MS = 300_000;
/** Refused from metadata alone, without spending time on decoding. */
const HARD_LIMIT_SECONDS = 305;
/** Allows 4K in either orientation. */
const MAX_SIDE = 4096;
const MAX_PIXELS = 4096 * 2304;
/** Five minutes at 240 frames per second. */
const MAX_FRAMES = 72_000;
/** Audio codecs pad their last block, so audio can end just after the video. */
const AUDIO_PADDING_MS = 100;
const PROBE_TIMEOUT_MS = 15_000;
const DECODE_TIMEOUT_MS = 900_000;

type MediaErrorCode =
  | "unsupported_media"
  | "damaged_media"
  | "no_video"
  | "no_audio"
  | "too_long"
  | "too_large_picture"
  | "too_many_frames";

/** The file itself is the problem, so trying again cannot help. */
export class MediaError extends Error {
  readonly code: MediaErrorCode;

  constructor(code: MediaErrorCode) {
    super(`media ${code}`);
    this.name = "MediaError";
    this.code = code;
  }
}

/**
 * Input options for untrusted files. They stop playlists and other formats that
 * could make FFmpeg open further files or network addresses.
 */
export const SAFE_INPUT = [
  "-protocol_whitelist",
  "file",
  "-format_whitelist",
  "mov,matroska",
];

const seconds = z.coerce.number().finite().optional().catch(undefined);
const ProbeSchema = z.object({
  format: z.object({ duration: seconds }),
  streams: z.array(
    z.object({
      index: z.int().nonnegative(),
      codec_type: z.string().optional(),
      width: z.int().optional(),
      height: z.int().optional(),
      duration: seconds,
      color_space: z.string().optional(),
      color_transfer: z.string().optional(),
      disposition: z.object({ attached_pic: z.int() }).partial().optional(),
      side_data_list: z
        .array(z.object({ rotation: z.number().optional() }))
        .optional(),
    }),
  ),
});

/** How the numbers of a picture are meant. "hd" and "sd" are the usual guess
 * for files that do not say it. */
export type VideoColor = "stated" | "hd" | "sd" | "hdr";

function colorOf({ color_space: space, color_transfer: transfer, width = 0, height = 0 }: {
  color_space?: string | undefined;
  color_transfer?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
}): VideoColor {
  if (transfer === "arib-std-b67" || transfer === "smpte2084") return "hdr";
  if (space && !["unknown", "reserved"].includes(space)) return "stated";
  return Math.min(width, height) >= 720 ? "hd" : "sd";
}

export interface MediaInfo {
  /** measured by decoding, 1 to 300000 */
  durationMs: number;
  /** size as stored. Rotation is in degrees and not yet applied. */
  video: { index: number; width: number; height: number; rotation: number; color: VideoColor };
  audio: { index: number };
}

/** Reads FFmpeg's framecrc output and returns how each output stream ended. */
function measure(text: string) {
  const streams = [
    { base: 0, frames: 0, endSeconds: 0 },
    { base: 0, frames: 0, endSeconds: 0 },
  ];
  for (const line of text.split("\n")) {
    const base = /^#tb (\d): (\d+)\/(\d+)/.exec(line);
    if (base) {
      const stream = streams[Number(base[1])];
      if (stream) stream.base = Number(base[2]) / Number(base[3]);
      continue;
    }
    if (line.startsWith("#")) continue;
    // stream, dts, pts, duration, size, checksum
    const [index, , pts, duration] = line.split(",").map(Number);
    const stream = streams[index ?? -1];
    if (!stream || !Number.isFinite(pts) || !line.trim()) continue;
    stream.frames += 1;
    stream.endSeconds = Math.max(
      stream.endSeconds,
      ((pts ?? 0) + (duration ?? 0)) * stream.base,
    );
  }
  return streams;
}

function rethrow(error: unknown, code: MediaErrorCode): never {
  // A timeout, abort or missing program is not the file's fault.
  if (error instanceof ProcessError && error.code === "failed") {
    throw new MediaError(code);
  }
  throw error;
}

/** @param file absolute path */
export async function probeMedia(
  env: Pick<WorkerEnv, "FFMPEG_PATH" | "FFPROBE_PATH">,
  file: string,
  { signal, run = runProcess }: { signal: AbortSignal; run?: typeof runProcess },
): Promise<MediaInfo> {
  const output = await run(
    env.FFPROBE_PATH,
    [
      ...["-v", "error", ...SAFE_INPUT],
      ...["-show_format", "-show_streams", "-of", "json", `file:${file}`],
    ],
    { signal, timeoutMs: PROBE_TIMEOUT_MS },
  ).catch((error) => rethrow(error, "unsupported_media"));
  const { format, streams } = ProbeSchema.parse(JSON.parse(output));

  const video = streams.find(
    (stream) =>
      stream.codec_type === "video" && !stream.disposition?.attached_pic,
  );
  const audio = streams.find((stream) => stream.codec_type === "audio");
  if (!video) throw new MediaError("no_video");
  if (!audio) throw new MediaError("no_audio");
  const { width = 0, height = 0 } = video;
  if (width < 1 || height < 1) throw new MediaError("damaged_media");
  if (Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS) {
    throw new MediaError("too_large_picture");
  }
  const declared = [format.duration, video.duration, audio.duration];
  if (declared.some((value) => value !== undefined && value > HARD_LIMIT_SECONDS)) {
    throw new MediaError("too_long");
  }

  const decoded = await run(
    env.FFMPEG_PATH,
    [
      ...["-v", "error", "-nostdin", ...SAFE_INPUT],
      ...["-max_pixels", String(MAX_PIXELS), "-i", `file:${file}`],
      ...["-map", `0:${video.index}`, "-map", `0:${audio.index}`],
      // Tiny pictures keep the checksums cheap. Every frame is still decoded.
      // One frame and one second over the limits is enough to see them passed.
      // Do not use -frames:v here. It also ends the sound with the picture.
      ...["-vf", `trim=end_frame=${MAX_FRAMES + 1},scale=16:16`],
      ...["-fps_mode", "passthrough", "-t", String(HARD_LIMIT_SECONDS + 1)],
      ...["-max_error_rate", "0.05", "-f", "framecrc", "-"],
    ],
    { signal, timeoutMs: DECODE_TIMEOUT_MS },
  ).catch((error) => rethrow(error, "damaged_media"));
  const [picture, sound] = measure(decoded);
  if (!picture?.frames || !sound?.frames) throw new MediaError("damaged_media");
  if (picture.frames > MAX_FRAMES) throw new MediaError("too_many_frames");

  const pictureMs = Math.round(picture.endSeconds * 1000);
  const soundMs = Math.round(sound.endSeconds * 1000);
  const durationMs =
    soundMs <= pictureMs + AUDIO_PADDING_MS ? pictureMs : soundMs;
  if (durationMs < 1) throw new MediaError("damaged_media");
  if (durationMs > MAX_DURATION_MS) throw new MediaError("too_long");

  const rotation = video.side_data_list?.find(
    (data) => data.rotation !== undefined,
  )?.rotation;
  return {
    durationMs,
    video: { index: video.index, width, height, rotation: rotation ?? 0, color: colorOf(video) },
    audio: { index: audio.index },
  };
}
