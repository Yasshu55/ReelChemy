// Reads a reference video like raw footage and measures it (SPEC.md §6.10).
// Used by the job of the web app and by `pnpm styles:reference`.
import { readFile } from "node:fs/promises";
import {
  evenly,
  FPS,
  measureReference,
  pickReferenceFrames,
  type ReferenceFrame,
  type ReferenceMeasures,
  type TextSample,
  type TranscriptWord,
} from "@reelchemy/edl";
import type { WorkerEnv } from "../env.ts";
import { findPeople, readScores } from "../faces/index.ts";
import { sureCuts } from "../faces/shots.ts";
import { takeFrames } from "../frames.ts";
import { createMaster } from "../master.ts";
import { probeMedia } from "../probe.ts";
import { runProcess } from "../process.ts";
import { transcribe } from "../stt/index.ts";
import { findTextLines } from "./text.ts";

/** Pixels on the long side of the pictures for the model. */
export const REFERENCE_SIZE = 960;
/** Print is looked for this often in a second, at this many pixels on the long side. */
const LOOKS = 2;
const LOOK_SIZE = 640;
const LOOK_TIMEOUT_MS = 900_000;
/** Of what is said from one picture to the next. */
const MAX_SAID = 240;

export interface ReadFrame extends ReferenceFrame {
  /** What is said until the next picture. */
  said: string;
}
export interface SpeechChoice {
  provider: Parameters<typeof transcribe>[1];
  mode: Parameters<typeof transcribe>[2]["mode"];
}
export interface ReferenceReading {
  measures: ReferenceMeasures;
  frames: ReadFrame[];
  /** JPEG as base64, one for each frame. */
  pictures: string[];
  /** Null if there was no speech that could be read. */
  transcription: { provider: string; model: string; ms: number } | null;
}

/** Looks for lines of print, twice in a second. */
async function readText({ FFMPEG_PATH }: Pick<WorkerEnv, "FFMPEG_PATH">, file: string, picture: { width: number; height: number }, signal: AbortSignal): Promise<TextSample[]> {
  const scale = Math.min(1, LOOK_SIZE / Math.max(picture.width, picture.height));
  const [width, height] = [picture.width, picture.height].map((side) => Math.max(2, Math.round(side * scale))) as [number, number];
  const samples: TextSample[] = [];
  const size = width * height;
  let [pixels, filled] = [new Uint8Array(size), 0];
  const every = FPS / LOOKS;
  await runProcess(
    FFMPEG_PATH,
    ["-v", "error", "-nostdin", "-i", `file:${file}`, "-vf", `select='not(mod(n,${every}))',scale=${width}:${height}:flags=area`, "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
    {
      signal,
      timeoutMs: LOOK_TIMEOUT_MS,
      onOutput: async (chunk) => {
        for (let at = 0; at < chunk.length; ) {
          const part = chunk.subarray(at, at + size - filled);
          pixels.set(part, filled);
          at += part.length;
          filled += part.length;
          if (filled < size) continue;
          samples.push({ ms: Math.round((samples.length * every * 1_000) / FPS), lines: findTextLines({ pixels, width, height }) });
          [pixels, filled] = [new Uint8Array(size), 0];
        }
      },
    },
  );
  return samples;
}

/**
 * Everything that can be known without a model. The file is checked like an
 * upload of raw footage. Speech that cannot be read costs only the numbers
 * that need it.
 */
export async function readReference(
  env: WorkerEnv,
  file: string,
  directory: string,
  { stt, jobId, signal }: { stt: SpeechChoice | null; jobId: string; signal: AbortSignal },
): Promise<ReferenceReading> {
  const info = await probeMedia(env, file, { signal });
  const { durationMs } = info;
  const master = await createMaster(env, file, info, directory, { signal });
  const scores = await readScores(env, master.masterFile, signal);
  const people = await findPeople(env, master, durationMs, { signal, scores });
  const samples = await readText(env, master.masterFile, master.picture, signal);
  // The only part that costs money comes last.
  const startedAt = performance.now();
  let words: TranscriptWord[] = [];
  let transcription: ReferenceReading["transcription"] = null;
  if (stt) {
    try {
      const { transcript } = await transcribe(env, stt.provider, {
        wav: new Uint8Array(await readFile(master.speechFile)), durationMs, mode: stt.mode, signal, jobId, batchId: null, onBatchId: async () => undefined,
      });
      words = transcript.words;
      transcription = { provider: transcript.provider, model: transcript.model, ms: Math.round(performance.now() - startedAt) };
    } catch (error) {
      signal.throwIfAborted();
      console.warn(`the speech of a reference was not read: ${error instanceof Error ? error.message : "unknown"}`);
    }
  }

  const cutsMs = sureCuts(scores).map((frame) => Math.round((frame * 1_000) / FPS));
  const { measures, captionedMs } = measureReference({ durationMs, picture: master.picture, cutsMs, people, samples, words });
  const picked = pickReferenceFrames(cutsMs, durationMs, captionedMs);
  const frameOf = (ms: number) => Math.min(master.frames - 1, Math.floor((ms * FPS) / 1_000));
  const pictures = await takeFrames(env, master.masterFile, picked.map(({ ms }) => frameOf(ms)), REFERENCE_SIZE, directory, signal);
  const frames = picked.map((frame, index) => {
    const until = picked[index + 1]?.ms ?? durationMs;
    const said = words.filter(({ startMs }) => startMs >= (index === 0 ? 0 : frame.ms) && startMs < until).map(({ text }) => text).join(" ");
    return { ...frame, said: said.slice(0, MAX_SAID) };
  });
  return { measures, frames, pictures, transcription };
}

/** Which pictures stand for the look if no model chose: spread over the video, those with captions first. */
export function pickStills(frames: readonly ReferenceFrame[], most: number): number[] {
  const all = frames.map((frame, index) => ({ ...frame, index }));
  const captioned = evenly(all.filter(({ hasCaption }) => hasCaption), Math.ceil(most / 2));
  const others = evenly(all.filter((one) => !captioned.includes(one)), most - captioned.length);
  return [...captioned, ...others].map(({ index }) => index).sort((a, b) => a - b);
}
