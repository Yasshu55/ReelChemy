// Reads what a video shows and sounds like, so a preview and its export can be
// compared: the frame number in the picture, the highlighted word, the samples.
import { execFileSync } from "node:child_process";
import { mediaTools } from "./media.ts";
import { numberAt } from "./numbered.ts";

/** Small enough to be quick, large enough to tell words apart. */
const WIDTH = 270;
const HEIGHT = 480;
/** The seeded edit uses this color for the spoken word, and nothing else does. */
export const HIGHLIGHT = "#FF00FF";

interface Mark {
  /** the source frame in the picture */
  source: number;
  /** of the highlighted word, in pixels of a picture 270 wide */
  box: [left: number, right: number, top: number, bottom: number] | null;
}

/** Reads every frame of a video, or one screenshot of the player. */
export function readMarks(input: string | Buffer): Mark[] {
  const pixels = execFileSync(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", "-i", typeof input === "string" ? input : "-", "-vf", `scale=${WIDTH}:${HEIGHT}:flags=area`,
      "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
    { ...(typeof input === "string" ? {} : { input }), windowsHide: true, maxBuffer: 1_000_000_000 },
  );
  const size = WIDTH * HEIGHT * 3;
  return Array.from({ length: pixels.length / size }, (_, i) => {
    const frame = pixels.subarray(i * size, (i + 1) * size);
    const row = Math.round(HEIGHT * 0.32) * WIDTH;
    let box: Mark["box"] = null;
    for (let y = HEIGHT / 2; y < HEIGHT; y += 1) {
      for (let x = 0; x < WIDTH; x += 1) {
        const at = (y * WIDTH + x) * 3;
        const [r = 0, g = 0, b = 0] = [frame[at], frame[at + 1], frame[at + 2]];
        if (Math.min(r, b) - g < 140) continue;
        box = box
          ? [Math.min(box[0], x), Math.max(box[1], x), box[2], y]
          : [x, x, y, y];
      }
    }
    return { source: numberAt((share) => frame[(row + Math.floor(share * WIDTH)) * 3] ?? 0), box };
  });
}

export const sameBox = (a: Mark["box"], b: Mark["box"], tolerance = 2) =>
  a === null || b === null ? a === b : a.every((edge, i) => Math.abs(edge - (b[i] ?? 0)) <= tolerance);

/**
 * The sound as a player plays it: mixed to one channel, without the silence
 * that AAC adds in front.
 */
export function readSound(file: string) {
  const bytes = execFileSync(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", "-i", file, "-af", "pan=mono|c0=0.5*c0+0.5*c1", "-ar", "48000", "-f", "f32le", "-"],
    { windowsHide: true, maxBuffer: 100_000_000 },
  );
  return new Float32Array(new Uint8Array(bytes).buffer);
}

/** How well `sound` repeats `reference` between two samples. */
export function compareSound(
  reference: Float32Array,
  sound: Float32Array,
  start: number,
  end: number,
  maxLag = 1_200,
) {
  const match = (lag: number) => {
    let [product, energy, other] = [0, 0, 0];
    for (let i = start; i < end; i += 1) {
      const a = reference[i] ?? 0;
      const b = sound[i + lag] ?? 0;
      product += a * b;
      energy += a * a;
      other += b * b;
    }
    return { lag, likeness: product / Math.sqrt(energy * other || 1), gain: product / (energy || 1) };
  };
  let best = match(0);
  for (let lag = -maxLag; lag <= maxLag; lag += 1) {
    const found = match(lag);
    if (found.likeness > best.likeness) best = found;
  }
  return best;
}
