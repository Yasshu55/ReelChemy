// Finds the shots of a video and the people in them, on this computer.
import type { SeenShot } from "@reelchemy/edl";
import type { WorkerEnv } from "../env.ts";
import { ProcessError, runProcess } from "../process.ts";
import { createThreads } from "../threads.ts";
import type { Face } from "./detect.ts";
import { findShots, type Sample, sureCuts } from "./shots.ts";
import type { Question } from "./thread.ts";

/** A video up to this length is looked at more often. */
const SHORT_VIDEO_FRAMES = 2_700;
const OFTEN = 10;
const SELDOM = 15;
/** Enough to find a face that is a 25th of the picture wide. */
const PIXELS = 640 * 384;
const TIMEOUT_MS = 900_000;

interface Master {
  masterFile: string;
  frames: number;
  picture: { width: number; height: number };
}

/** How much each frame differs from the one before. */
export async function readScores({ FFMPEG_PATH }: Pick<WorkerEnv, "FFMPEG_PATH">, file: string, signal: AbortSignal): Promise<number[]> {
  const output = await runProcess(
    FFMPEG_PATH,
    ["-v", "error", "-nostdin", "-i", `file:${file}`, "-vf", "scale=160:-2,select='gte(scene,0)',metadata=print:key=lavfi.scene_score:file=-", "-f", "null", "-"],
    { signal, timeoutMs: TIMEOUT_MS },
  );
  return [...output.matchAll(/scene_score=([\d.]+)/g)].map((match) => Number(match[1]));
}

/** The picture as it is looked at: made smaller, on a canvas with sides that the network needs. */
function canvasOf({ width, height }: Master["picture"]) {
  const shape = width / height;
  const scale = Math.min(1, Math.sqrt(PIXELS * shape) / width);
  const inner = { width: Math.max(2, Math.floor(width * scale)), height: Math.max(2, Math.floor(height * scale)) };
  const round = (length: number) => Math.ceil(length / 32) * 32;
  return { inner, width: round(inner.width), height: round(inner.height) };
}

/** The shots of a finished master, and where the faces are during each. */
export async function findPeople(
  env: Pick<WorkerEnv, "FFMPEG_PATH">,
  { masterFile, frames, picture }: Master,
  durationMs: number,
  { signal, scores: known }: { signal: AbortSignal; /** If they were read before. */ scores?: number[] },
): Promise<SeenShot[]> {
  const scores = known ?? (await readScores(env, masterFile, signal));
  const every = frames <= SHORT_VIDEO_FRAMES ? OFTEN : SELDOM;
  // Also both ends of every shot, so that a short one is not missed.
  const ends = [...sureCuts(scores).flatMap((cut) => [cut - 1, cut]), frames - 1];
  const wanted = [...new Set([...Array.from({ length: Math.ceil(frames / every) }, (_, index) => index * every), ...ends])].sort((a, b) => a - b);
  const extra = ends.filter((frame) => frame % every !== 0);

  const { inner, width, height } = canvasOf(picture);
  const size = width * height * 3;
  const select = [`not(mod(n,${every}))`, ...extra.map((frame) => `eq(n,${frame})`)].join("+");
  const filter = `select='${select}',scale=${inner.width}:${inner.height}:flags=area,pad=${width}:${height}:0:0`;
  const detectors = createThreads<Question, Face[]>(new URL("./thread.ts", import.meta.url));
  try {
    const found: Promise<Face[]>[] = [];
    let [pixels, filled] = [new Uint8Array(size), 0];
    await runProcess(
      env.FFMPEG_PATH,
      ["-v", "error", "-nostdin", "-i", `file:${masterFile}`, "-vf", filter, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
      {
        signal,
        timeoutMs: TIMEOUT_MS,
        onOutput: async (chunk) => {
          for (let at = 0; at < chunk.length; ) {
            const part = chunk.subarray(at, at + size - filled);
            pixels.set(part, filled);
            at += part.length;
            filled += part.length;
            if (filled < size) continue;
            const { answer } = await detectors.ask({ pixels, width, height });
            answer.catch(() => {}); // Reported below, once all have been asked.
            found.push(answer);
            [pixels, filled] = [new Uint8Array(size), 0];
          }
        },
      },
    );
    const samples = (await Promise.all(found)).map((faces, index): Sample => ({
      frame: wanted[index]!,
      faces: faces.map((face) => ({
        x: (face.x / inner.width) * 100,
        y: (face.y / inner.height) * 100,
        width: (face.width / inner.width) * 100,
        height: (face.height / inner.height) * 100,
      })),
    }));
    if (samples.length !== wanted.length) throw new ProcessError("failed", "frames are missing");
    return findShots(scores, samples, frames, durationMs);
  } finally {
    await detectors.close();
  }
}
