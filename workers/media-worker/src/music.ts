// Turns uploaded music into the one file that the editor and the export play
// (SPEC.md §7.9): 48 kHz, two channels, of an even loudness, repeated until it
// is as long as the longest video, and without what the file says about itself.
import { stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readMeasures } from "./export-checks.ts";
import { ProcessError, runProcess } from "./process.ts";
import type { WorkerEnv } from "./env.ts";

/** 50 MiB. Must match MAX_MUSIC_BYTES in the web app. */
export const MAX_MUSIC_BYTES = 52_428_800;
/** No video is longer. */
const LENGTH_SECONDS = 300;
const SAMPLE_RATE = 48_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2 * 2;
const WAV_HEADER = 44;
const LEAST_MS = 1_000;
/** At full volume still quieter than a voice, which is usually at -20 to -14. */
const TARGET_LUFS = -23;
/** More would only make the noise of a very quiet file loud. */
const MAX_GAIN_DB = 20;
const PROBE_TIMEOUT_MS = 15_000;
const CONVERT_TIMEOUT_MS = 90_000;

type MusicErrorCode = "unsupported" | "damaged" | "too_short" | "silent";

/** The file itself is the problem, so trying again cannot help. */
export class MusicError extends Error {
  readonly code: MusicErrorCode;

  constructor(code: MusicErrorCode) {
    super(`music ${code}`);
    this.name = "MusicError";
    this.code = code;
  }
}

/** What an upload may claim to be, with the only reader that may open it. */
const READERS = { "audio/mpeg": "mp3", "audio/mp4": "mov", "audio/wav": "wav" } as const;
export const MUSIC_TYPES = ["audio/mpeg", "audio/mp4", "audio/wav"] as const;
export type MusicType = (typeof MUSIC_TYPES)[number];

const ProbeSchema = z.object({
  streams: z.array(z.object({ codec_type: z.string().optional(), disposition: z.object({ attached_pic: z.int() }).partial().optional() })),
});

/** A timeout, abort or missing program is not the file's fault. */
const blame = (code: MusicErrorCode) => (error: unknown): never => {
  throw error instanceof ProcessError && error.code === "failed" ? new MusicError(code) : error;
};

/** @returns the new file and how long the piece is before it is repeated */
export async function normalizeMusic(
  env: Pick<WorkerEnv, "FFMPEG_PATH" | "FFPROBE_PATH">,
  type: MusicType,
  source: string,
  directory: string,
  signal: AbortSignal,
): Promise<{ file: string; durationMs: number }> {
  // Another kind of file under this name is refused before anything is decoded.
  const input = ["-protocol_whitelist", "file", "-format_whitelist", READERS[type]];
  const probed = await runProcess(
    env.FFPROBE_PATH,
    ["-v", "error", ...input, "-show_streams", "-of", "json", `file:${source}`],
    { signal, timeoutMs: PROBE_TIMEOUT_MS },
  ).catch(blame("unsupported"));
  const { streams } = ProbeSchema.parse(JSON.parse(probed));
  // The cover of an album counts as a picture of the file, a film does not.
  const isFilm = streams.some(({ codec_type: kind, disposition }) => kind === "video" && !disposition?.attached_pic);
  if (isFilm || !streams.some(({ codec_type: kind }) => kind === "audio")) throw new MusicError("unsupported");

  const convert = (args: string[]) => runProcess(env.FFMPEG_PATH, ["-v", "error", "-nostdin", ...args], { signal, timeoutMs: CONVERT_TIMEOUT_MS });
  const wav = ["-c:a", "pcm_s16le", "-map_metadata", "-1", "-fflags", "+bitexact", "-f", "wav"];
  const plain = path.join(directory, "plain.wav");
  await convert([...input, "-i", `file:${source}`, "-map", "0:a:0", "-t", String(LENGTH_SECONDS), "-ar", String(SAMPLE_RATE), "-ac", "2", ...wav, `file:${plain}`]).catch(blame("damaged"));
  const durationMs = Math.round((((await stat(plain)).size - WAV_HEADER) / BYTES_PER_SECOND) * 1_000);
  if (durationMs < LEAST_MS) throw new MusicError("too_short");

  const measured = await runProcess(
    env.FFMPEG_PATH,
    ["-v", "error", "-nostdin", "-i", `file:${plain}`, "-af", "ebur128=metadata=1,ametadata=print:key=lavfi.r128.I:file=-", "-f", "null", "-"],
    { signal, timeoutMs: CONVERT_TIMEOUT_MS, maxOutputBytes: 10_000_000 },
  );
  const { loudness } = readMeasures(measured, 0);
  if (loudness === null) throw new MusicError("silent");
  const gain = Math.min(MAX_GAIN_DB, TARGET_LUFS - loudness);

  // Without a click where the piece ends and starts again.
  const edge = 0.01;
  const even = path.join(directory, "even.wav");
  const filters = [`volume=${gain.toFixed(1)}dB`, "alimiter=limit=0.9:level=false", `afade=t=in:d=${edge}`, `afade=t=out:st=${(durationMs / 1_000 - edge).toFixed(3)}:d=${edge}`];
  await convert(["-i", `file:${plain}`, "-af", filters.join(","), "-ar", String(SAMPLE_RATE), ...wav, `file:${even}`]);

  const file = path.join(directory, "music.m4a");
  await convert([
    ...["-stream_loop", "-1", "-i", `file:${even}`, "-t", String(LENGTH_SECONDS)],
    ...["-c:a", "aac", "-b:a", "160k", "-map_metadata", "-1", "-movflags", "+faststart", "-f", "mp4", `file:${file}`],
  ]);
  return { file, durationMs };
}
