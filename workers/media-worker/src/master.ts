// Turns a checked upload into the only files that later steps use: a constant
// 30 fps picture, its sound, and a copy of the sound for speech recognition.
import path from "node:path";
import { quantizeMs } from "@reelchemy/edl";
import { z } from "zod";
import { MediaError, SAFE_INPUT, type MediaInfo, type VideoColor } from "./probe.ts";
import { ProcessError, runProcess } from "./process.ts";
import type { WorkerEnv } from "./env.ts";

const SAMPLE_RATE = 48_000;
const SPEECH_RATE = 16_000;
const ENCODE_TIMEOUT_MS = 1_800_000;
const PROBE_TIMEOUT_MS = 15_000;

// Shrinks a large picture until it just covers a 1080x1920 export. Never
// enlarges. Sides are even because yuv420p needs it, and pixels become square.
const SCALE = "min(1,max(1080/(iw*sar),1920/ih))";
const SIZE = `w='max(2,trunc(iw*sar*${SCALE}/2)*2)':h='max(2,trunc(ih*${SCALE}/2)*2)'`;

/**
 * Every master has the same standard colors. Browsers and the renderer read
 * other kinds differently, and the export would not look like the preview.
 */
const COLORS: Record<VideoColor, string[]> = {
  stated: [`scale=${SIZE}:out_color_matrix=bt709:out_range=tv`],
  hd: [`scale=${SIZE}:in_color_matrix=bt709:out_color_matrix=bt709:out_range=tv`],
  sd: [`scale=${SIZE}:in_color_matrix=bt601:out_color_matrix=bt709:out_range=tv`],
  // Phones film brighter than a normal screen can show. Brings that into range.
  hdr: [
    `scale=${SIZE}`,
    // Only the transfer is always stated, and these belong to it.
    "zscale=matrixin=bt2020nc:primariesin=bt2020:transfer=linear:npl=203",
    "format=gbrpf32le",
    "zscale=primaries=bt709",
    "tonemap=tonemap=mobius:desat=0",
    "zscale=transfer=bt709:matrix=bt709:range=limited",
  ],
};
const pictureOf = (color: VideoColor, frames: number) => [
  ...COLORS[color],
  "setsar=1",
  // Starting at zero repeats the first frame if the picture begins late.
  "fps=fps=30:start_time=0",
  // Repeats the last frame if the sound is longer. The end must be set here too:
  // with -frames:v alone, FFmpeg 6.1 repeats it for ever.
  "tpad=stop=-1:stop_mode=clone",
  `trim=end_frame=${frames}`,
  "format=yuv420p",
  "setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709",
].join(",");

interface Master {
  /** H.264 MP4 without sound, ready for streaming */
  masterFile: string;
  /** 48 kHz stereo WAV */
  audioFile: string;
  /** 16 kHz mono WAV of the same sound */
  speechFile: string;
  frames: number;
  /** The size of the master, upright and with square pixels. */
  picture: { width: number; height: number };
}

const SizeSchema = z.object({ streams: z.tuple([z.object({ width: z.int().positive(), height: z.int().positive() })]) });

/** Asks the file itself, so that rotation and odd pixels are already settled. */
async function readSize({ FFPROBE_PATH }: Pick<WorkerEnv, "FFPROBE_PATH">, file: string, signal: AbortSignal) {
  const output = await runProcess(
    FFPROBE_PATH,
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "json", `file:${file}`],
    { signal, timeoutMs: PROBE_TIMEOUT_MS },
  );
  const { width, height } = SizeSchema.parse(JSON.parse(output)).streams[0];
  return { width, height };
}

/**
 * All three files start at the same instant and cover exactly durationMs. A
 * stream that starts late or ends early is filled with a still or silence.
 *
 * @param file the checked upload
 * @param info from probeMedia
 * @param directory where to write the new files
 */
export async function createMaster(
  env: Pick<WorkerEnv, "FFMPEG_PATH" | "FFPROBE_PATH">,
  file: string,
  info: MediaInfo,
  directory: string,
  { signal }: { signal: AbortSignal },
): Promise<Master> {
  const { durationMs, video, audio } = info;
  // The same rounding as the edit schedule, so every source frame exists.
  const frames = quantizeMs(durationMs);
  const samples = durationMs * (SAMPLE_RATE / 1000);
  const masterFile = path.join(directory, "master.mp4");
  const audioFile = path.join(directory, "audio.wav");
  const speechFile = path.join(directory, "speech.wav");

  const sound = [
    // Fills gaps and a late start with silence, using the file's timestamps.
    `aresample=${SAMPLE_RATE}:async=1:first_pts=0:min_hard_comp=0.03`,
    "aformat=sample_fmts=s16:channel_layouts=stereo",
    "apad",
    `atrim=end_sample=${samples}`,
    "asplit=2",
  ].join(",");
  const graph = [
    `[0:${video.index}]${pictureOf(video.color, frames)}[picture]`,
    `[0:${audio.index}]${sound}[sound][copy]`,
    `[copy]aresample=${SPEECH_RATE},aformat=sample_fmts=s16:channel_layouts=mono[speech]`,
  ].join(";");
  const wav = ["-c:a", "pcm_s16le", "-map_metadata", "-1", "-f", "wav"];

  try {
    await runProcess(
      env.FFMPEG_PATH,
      [
        ...["-v", "error", "-nostdin", ...SAFE_INPUT, "-i", `file:${file}`],
        ...["-filter_complex", graph],
        ...["-map", "[picture]", "-frames:v", String(frames)],
        ...["-c:v", "libx264", "-preset", "veryfast", "-crf", "18"],
        // A keyframe every half second and no B-frames keep seeking quick.
        ...["-g", "15", "-bf", "0", "-map_metadata", "-1"],
        ...["-movflags", "+faststart", `file:${masterFile}`],
        ...["-map", "[sound]", ...wav, `file:${audioFile}`],
        ...["-map", "[speech]", ...wav, `file:${speechFile}`],
      ],
      { signal, timeoutMs: ENCODE_TIMEOUT_MS },
    );
  } catch (error) {
    if (error instanceof ProcessError && error.code === "failed") {
      throw new MediaError("damaged_media");
    }
    throw error;
  }
  return { masterFile, audioFile, speechFile, frames, picture: await readSize(env, masterFile, signal) };
}
