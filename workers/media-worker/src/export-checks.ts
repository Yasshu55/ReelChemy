// Looks at a finished export once more: how loud it is, whether it goes black,
// and whether a word or a face was cut (SPEC.md §7.4). What it finds is told to
// the user. It never holds an export back.
import { buildSchedule, countCutWords, type EdlV1, FPS } from "@reelchemy/edl";
import { countCutFaces } from "@reelchemy/remotion/face-check";
import type { WorkerEnv } from "./env.ts";
import { runProcess } from "./process.ts";

export interface ExportChecks {
  /** Of the whole video, in LUFS. Null if it is silent or could not be measured. */
  loudness: number | null;
  /** How long the picture is black, in milliseconds. */
  blackMs: number;
  /** Words that a cut goes through. */
  cutWords: number;
  /** Frames in which an edge cuts a face. */
  cutFaceFrames: number;
}

const TIMEOUT_MS = 180_000;
/** A shorter black flash belongs to a cut in the footage. */
const LEAST_BLACK_SECONDS = 0.2;
/** What the meter says about silence. */
const SILENT_LUFS = -69;

/**
 * Reads what FFmpeg's filters printed: the last loudness, and each black
 * stretch. One that lasts to the end of the video has a start and no end.
 */
export function readMeasures(output: string, seconds: number): Pick<ExportChecks, "loudness" | "blackMs"> {
  const all = (name: string) => [...output.matchAll(new RegExp(`^lavfi\\.${name}=(-?[\\d.]+)`, "gm"))].map(([, value]) => Number(value));
  const last = all("r128\\.I").at(-1);
  const ends = all("black_end");
  // It prints short ones too, although it was told not to.
  const stretches = all("black_start").map((start, index) => (ends[index] ?? seconds) - start);
  const blackSeconds = stretches.filter((length) => length >= LEAST_BLACK_SECONDS).reduce((sum, length) => sum + length, 0);
  return { loudness: last === undefined || last <= SILENT_LUFS ? null : Math.round(last * 10) / 10, blackMs: Math.round(blackSeconds * 1000) };
}

/** The picture is judged small, which is as good for black and much faster. */
const measure = async (env: Pick<WorkerEnv, "FFMPEG_PATH">, file: string, seconds: number, signal: AbortSignal) =>
  readMeasures(
    await runProcess(
      env.FFMPEG_PATH,
      [
        ...["-v", "error", "-nostdin", "-i", `file:${file}`],
        ...["-filter_complex", `[0:v]scale=160:-2,blackdetect=d=${LEAST_BLACK_SECONDS},metadata=print:file=-[v];[0:a]ebur128=metadata=1,ametadata=print:key=lavfi.r128.I:file=-[a]`],
        ...["-map", "[v]", "-map", "[a]", "-f", "null", "-"],
      ],
      { signal, timeoutMs: TIMEOUT_MS, maxOutputBytes: 60_000_000 },
    ),
    seconds,
  );

export async function checkExport(env: Pick<WorkerEnv, "FFMPEG_PATH">, file: string, edl: EdlV1, signal: AbortSignal): Promise<ExportChecks> {
  const measured = await measure(env, file, buildSchedule(edl.keepSegments).durationInFrames / FPS, signal).catch(() => {
    signal.throwIfAborted();
    return { loudness: null, blackMs: 0 };
  });
  return { ...measured, cutWords: countCutWords(edl), cutFaceFrames: countCutFaces(edl) };
}
