// Finds the pauses. The result is stored once and never changes. The editor
// filters it, so it includes pauses shorter than most people will want to cut.
import { AnalysisSchema, type Analysis, type Silence } from "@reelchemy/edl";
import { runProcess } from "./process.ts";
import type { WorkerEnv } from "./env.ts";

const DETECTOR = "silencedetect=noise=-32dB:d=0.15";
const TIMEOUT_MS = 180_000;

/** Keeps intervals inside the source, in order, and joins any that touch. */
export function mergeSilences(intervals: Silence[], durationMs: number): Silence[] {
  const merged: Silence[] = [];
  const inside = intervals
    .map(({ startMs, endMs }) => ({
      startMs: Math.max(0, startMs),
      endMs: Math.min(durationMs, endMs),
    }))
    .filter(({ startMs, endMs }) => endMs > startMs)
    .sort((a, b) => a.startMs - b.startMs);
  for (const next of inside) {
    const last = merged.at(-1);
    if (last && next.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, next.endMs);
    } else {
      merged.push(next);
    }
  }
  return merged;
}

/** Reads the filter's printed metadata. */
export function parseSilences(text: string, durationMs: number) {
  const found: Silence[] = [];
  let startMs: number | null = null;
  for (const [, edge, value] of text.matchAll(
    /^lavfi\.silence_(start|end)=(-?[\d.]+)/gm,
  )) {
    const ms = Math.round(Number(value) * 1000);
    if (edge === "start") {
      startMs = ms;
    } else if (startMs !== null) {
      found.push({ startMs, endMs: ms });
      startMs = null;
    }
  }
  // Silence that lasts to the end has a start but no end.
  if (startMs !== null) found.push({ startMs, endMs: durationMs });
  return mergeSilences(found, durationMs);
}

/** @param audioFile the WAV from createMaster */
export async function analyzeAudio(
  env: Pick<WorkerEnv, "FFMPEG_PATH">,
  audioFile: string,
  durationMs: number,
  { signal }: { signal: AbortSignal },
): Promise<Analysis> {
  const output = await runProcess(
    env.FFMPEG_PATH,
    [
      ...["-v", "error", "-nostdin", "-i", `file:${audioFile}`],
      ...["-af", `${DETECTOR},ametadata=mode=print:file=-`],
      ...["-f", "null", "-"],
    ],
    { signal, timeoutMs: TIMEOUT_MS },
  );
  return AnalysisSchema.parse({
    sourceDurationMs: durationMs,
    silences: parseSilences(output, durationMs),
  });
}
