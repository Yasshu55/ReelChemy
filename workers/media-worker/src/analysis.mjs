// Finds the pauses. The result is stored once and never changes. The editor
// filters it, so it includes pauses shorter than most people will want to cut.
import { AnalysisSchema } from "@reelchemy/edl";
import { runProcess } from "./process.mjs";

const DETECTOR = "silencedetect=noise=-32dB:d=0.15";
const TIMEOUT_MS = 60_000;

/** @typedef {import("@reelchemy/edl").Analysis} Analysis */
/** @typedef {import("@reelchemy/edl").Silence} Silence */

/**
 * Keeps intervals inside the source, in order, and joins any that touch.
 *
 * @param {Silence[]} intervals
 * @param {number} durationMs
 * @returns {Silence[]}
 */
export function mergeSilences(intervals, durationMs) {
  /** @type {Silence[]} */
  const merged = [];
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

/**
 * Reads the filter's printed metadata.
 *
 * @param {string} text
 * @param {number} durationMs
 */
export function parseSilences(text, durationMs) {
  /** @type {Silence[]} */
  const found = [];
  /** @type {number | null} */
  let startMs = null;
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

/**
 * @param {Pick<import("./env.mjs").WorkerEnv, "FFMPEG_PATH">} env
 * @param {string} audioFile the WAV from createMaster
 * @param {number} durationMs
 * @param {{ signal: AbortSignal }} options
 * @returns {Promise<Analysis>}
 */
export async function analyzeAudio(env, audioFile, durationMs, { signal }) {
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
