// A clip whose picture is its own frame number, so a test can read which frame
// is on screen. Made with FFmpeg and the real ingest code.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createMaster } from "../../workers/media-worker/src/master.ts";
import { probeMedia } from "../../workers/media-worker/src/probe.ts";
import { withJobDirectory } from "../../workers/media-worker/src/process.ts";
import { ffmpeg, mediaTools } from "./media.ts";

/** Nine bars of equal width. The first one is the lowest bit. */
const BITS = 9;
export const BARS = BITS;
const BAR = 12;

/** @param grayAt brightness at a share of the width */
export function numberAt(grayAt: (share: number) => number) {
  let number = 0;
  for (let bit = 0; bit < BITS; bit += 1) {
    if (grayAt((bit + 0.5) / BITS) > 120) number |= 1 << bit;
  }
  return number;
}

/**
 * The master and sound that ingest would store. At most 17 seconds, because
 * the bars count to 511.
 *
 * @param isWide 16:9, with the same number in its left and its right half
 */
export function makeNumberedMedia(seconds: number, isWide = false) {
  const { signal } = new AbortController();
  return withJobDirectory(async (directory) => {
    const clip = path.join(directory, "clip.mp4");
    const width = BITS * BAR * (isWide ? 2 : 1);
    const [height, size] = isWide ? [120, "1920:1080"] : [192, "1080:1920"];
    await ffmpeg([
      "-f", "lavfi", "-i",
      `nullsrc=size=${width}x${height}:rate=30:duration=${seconds},format=gray,geq=lum='235*mod(floor(N/pow(2,mod(floor(X/${BAR}),${BITS}))),2)',scale=${size}:flags=neighbor,format=yuv420p`,
      // Never repeats, so a test can tell where in the clip a sound is from.
      "-f", "lavfi", "-i", `anoisesrc=color=pink:seed=7:amplitude=0.4:sample_rate=48000:duration=${seconds},lowpass=f=4000`,
      "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", clip,
    ]);
    const info = await probeMedia(mediaTools, clip, { signal });
    const made = await createMaster(mediaTools, clip, info, directory, { signal });
    return {
      durationMs: info.durationMs,
      master: await readFile(made.masterFile),
      audio: await readFile(made.audioFile),
    };
  });
}

/**
 * Reads the number from a screenshot of a strip of the picture.
 *
 * @param png as wide as the picture
 */
export function readFrameNumber(png: Buffer, width: number) {
  const gray = grayLine(png, width);
  return numberAt((share) => gray[Math.floor(share * width)] ?? 0);
}

/** The brightness of each bar, by its position in the number. */
export const readBits = (bars: ReadonlyMap<number, number>) => numberAt((share) => bars.get(Math.floor(share * BITS)) ?? 0);

/** One line of brightness from a screenshot of a strip. */
export function grayLine(png: Buffer, width: number): Buffer {
  return execFileSync(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", "-i", "-", "-vf", `scale=${width}:1`, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { input: png, windowsHide: true },
  );
}

/** Reads the number of every frame of an exported video. */
export function readFrameNumbers(file: string): number[] {
  const width = BITS * BAR;
  const gray = execFileSync(
    mediaTools.FFMPEG_PATH,
    // The same strip as the preview tests read, above captions, below titles.
    ["-v", "error", "-i", file, "-vf", `crop=iw:4:0:ih*0.32,scale=${width}:1`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    { windowsHide: true, maxBuffer: 50_000_000 },
  );
  return Array.from({ length: gray.length / width }, (_, frame) =>
    numberAt((share) => gray[frame * width + Math.floor(share * width)] ?? 0),
  );
}
