// Creates small test videos with FFmpeg. Nothing is stored in the repository.
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { runProcess } from "../../workers/media-worker/src/process.mjs";

export const mediaTools = {
  FFMPEG_PATH: process.env.FFMPEG_PATH || "ffmpeg",
  FFPROBE_PATH: process.env.FFPROBE_PATH || "ffprobe",
};

/**
 * @param {string[]} args
 * @returns {Promise<string>}
 */
export function ffmpeg(args) {
  return runProcess(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", "-nostdin", "-y", ...args],
    { timeoutMs: 60_000 },
  );
}

/**
 * @typedef {object} ClipOptions
 * @property {number} [seconds]
 * @property {string} [size]
 * @property {number} [fps]
 * @property {number} [audioSeconds] if the sound has another length
 * @property {boolean} [audio]
 * @property {boolean} [video]
 * @property {string[]} [output] extra output options
 */

/**
 * A moving test picture with a tone. The extension of `name` picks the format.
 *
 * @param {string} directory
 * @param {string} name
 * @param {ClipOptions} [options]
 * @returns {Promise<string>} the new file's path
 */
export async function makeClip(directory, name, options = {}) {
  const { seconds = 2, size = "90x160", fps = 10, audio = true, video = true, output = [] } = options;
  const { audioSeconds = seconds } = options;
  const file = path.join(directory, name);
  const webm = name.endsWith(".webm");
  await ffmpeg([
    ...(video ? ["-f", "lavfi", "-i", `testsrc2=size=${size}:rate=${fps}:duration=${seconds}`] : []),
    ...(audio ? ["-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${audioSeconds}`] : []),
    ...(video
      ? webm
        ? ["-c:v", "libvpx", "-deadline", "realtime", "-cpu-used", "8"]
        : ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]
      : []),
    ...(audio ? ["-c:a", webm ? "libopus" : "aac"] : []),
    ...output,
    file,
  ]);
  return file;
}

/**
 * Overwrites the duration a WebM file declares. The frames stay as they are.
 *
 * @param {string} file
 * @param {number} seconds
 */
export async function declareWebmDuration(file, seconds) {
  const bytes = await readFile(file);
  // Element ID 0x4489, then a size byte that means eight bytes, a double in ms.
  const at = bytes.indexOf(Buffer.from([0x44, 0x89, 0x88]));
  if (at < 0) throw new Error("no duration element");
  bytes.writeDoubleBE(seconds * 1000, at + 3);
  await writeFile(file, bytes);
}
