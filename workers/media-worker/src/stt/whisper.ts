// Whisper, run on this machine by FFmpeg's "whisper" filter (FFmpeg 9 and
// later, built with whisper.cpp). Free, but it does not tell speakers apart,
// reports no confidence and often leaves "uh" and "um" out.
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { ProcessError, runProcess, withJobDirectory } from "../process.ts";
import { isFiller, SttError, type SttProvider } from "./provider.ts";
import type { TranscriptInputWord } from "@reelchemy/edl";
import type { WorkerEnv } from "../env.ts";

export type WhisperSettings = Pick<
  WorkerEnv,
  "FFMPEG_PATH" | "WHISPER_FFMPEG_PATH" | "WHISPER_MODEL" | "WHISPER_LANGUAGE" | "WHISPER_GPU" | "WHISPER_THREADS"
>;

const TIMEOUT_MS = 600_000;
const RATE = 16_000;
const BYTES_PER_MS = (RATE / 1000) * 2;
/** The filter's queue. Whisper reads at most 30 s at once. */
const WINDOW_SECONDS = 30;
const WINDOW_MS = WINDOW_SECONDS * 1000;
/** A cut is placed at the quietest moment this far before the end of a window. */
const SEARCH_MS = 5_000;
/** Sound is handed over in 100 ms pieces, so the queue fills to exactly 30 s. */
const PIECE_MS = 100;
/** A bracketed remark is not longer than this. */
const MAX_REMARK_WORDS = 8;

// cwd relative, so their paths need no escaping.
const INPUT = "speech.pcm";
const OUTPUT = "words.jsonl";

/** The 16 kHz mono 16-bit samples of a WAV file. */
export function pcmOf(wav: Uint8Array): Uint8Array {
  const data = Buffer.from(wav.buffer, wav.byteOffset, wav.byteLength);
  const tag = (at: number) => data.toString("ascii", at, at + 4);
  let known = false;
  if (data.length >= 12 && tag(0) === "RIFF" && tag(8) === "WAVE") {
    for (let at = 12; at + 8 <= data.length; ) {
      const size = data.readUInt32LE(at + 4);
      const body = at + 8;
      if (tag(at) === "fmt " && size >= 16 && body + 16 <= data.length) {
        // PCM (plain or extensible), one channel, 16 kHz, 16 bits.
        known = [1, 0xfffe].includes(data.readUInt16LE(body)) && data.readUInt16LE(body + 2) === 1
          && data.readUInt32LE(body + 4) === RATE && data.readUInt16LE(body + 14) === 16;
      }
      if (tag(at) === "data" && known) return data.subarray(body, Math.min(body + size, data.length));
      at = body + size + (size % 2);
    }
  }
  throw new SttError("rejected");
}

/** A part of the sound, in ms of the source. */
export interface Window {
  fromMs: number;
  toMs: number;
}

/**
 * The filter transcribes each full queue by itself, so a word across a border
 * would be cut in half. So each part ends in the quietest moment of its last
 * seconds, and is then filled with silence up to the full window.
 */
export function planWindows(pcm: Uint8Array): Window[] {
  const samples = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const totalMs = Math.floor(samples.length / BYTES_PER_MS);
  const loudness = (fromMs: number) => {
    let sum = 0;
    for (let at = fromMs * BYTES_PER_MS; at < (fromMs + PIECE_MS) * BYTES_PER_MS; at += 2) {
      sum += samples.readInt16LE(at) ** 2;
    }
    return sum;
  };
  const windows: Window[] = [];
  let fromMs = 0;
  while (totalMs - fromMs > WINDOW_MS) {
    let cut = fromMs + WINDOW_MS;
    let quietest = Infinity;
    // From the end, so that among equally quiet moments the latest wins.
    for (let at = fromMs + WINDOW_MS - PIECE_MS; at >= fromMs + WINDOW_MS - SEARCH_MS; at -= PIECE_MS) {
      const level = loudness(at);
      if (level < quietest) {
        quietest = level;
        cut = at + PIECE_MS / 2;
      }
    }
    windows.push({ fromMs, toMs: cut });
    fromMs = cut;
  }
  windows.push({ fromMs, toMs: totalMs });
  return windows;
}

/** The sound with each window filled to its full length. */
function padded(pcm: Uint8Array, windows: Window[]): Uint8Array {
  const result = new Uint8Array(windows.length * WINDOW_MS * BYTES_PER_MS);
  for (const [index, { fromMs, toMs }] of windows.entries()) {
    result.set(pcm.subarray(fromMs * BYTES_PER_MS, toMs * BYTES_PER_MS), index * WINDOW_MS * BYTES_PER_MS);
  }
  return result;
}

/**
 * A value inside a filtergraph is read twice: once as part of the graph and
 * once as an option of its filter. Both need their own escaping. A Windows path
 * gets forward slashes first.
 */
export function escapeFilterPath(file: string, separator: string = path.sep): string {
  return file.split(separator).join("/")
    .replace(/[\\':]/g, "\\$&")
    .replace(/[\\'[\],;]/g, "\\$&");
}

export function whisperArguments(settings: WhisperSettings & { WHISPER_MODEL: string }): string[] {
  const filter = [
    `model=${escapeFilterPath(settings.WHISPER_MODEL)}`,
    `language=${settings.WHISPER_LANGUAGE ?? "auto"}`,
    `queue=${WINDOW_SECONDS}`,
    `use_gpu=${settings.WHISPER_GPU ?? "false"}`,
    `destination=${OUTPUT}`,
    "format=json",
    // Since FFmpeg 9 the filter splits only between words, so 1 gives one word per line.
    "max_len=1",
  ].join(":");
  return [
    "-hide_banner", "-nostdin", "-loglevel", "error",
    ...(settings.WHISPER_THREADS ? ["-filter_threads", String(settings.WHISPER_THREADS)] : []),
    "-f", "s16le", "-ar", String(RATE), "-ac", "1", "-i", INPUT,
    "-af", `asetnsamples=n=${(RATE * PIECE_MS) / 1000}:p=0,whisper=${filter}`,
    "-f", "null", "-",
  ];
}

export interface Line {
  start: number;
  end: number;
  text: string;
  language: string | null;
}

/**
 * The filter's "JSON lines". It does not escape the text, so quotes and
 * backslashes arrive as they are and JSON.parse cannot read them.
 */
export function parseLines(output: string): Line[] {
  const pattern = /\{"start":(\d+),"end":(\d+),"text":"([\s\S]*?)"(?:,"language":"([^"\n]*)")?\}\r?\n/gy;
  const lines: Line[] = [];
  let read = 0;
  for (const match of output.matchAll(pattern)) {
    const [whole, start, end, text = "", language] = match;
    lines.push({ start: Number(start), end: Number(end), text, language: language ?? null });
    read += whole.length;
  }
  if (read !== output.length) throw new SttError("invalid_response");
  return lines;
}

const CLOSERS: Record<string, string> = { "[": "]", "(": ")", "{": "}", "*": "*" };

/** Drops what Whisper writes for sounds and silence, such as "[Music]" or "(applause)". */
function spoken(lines: Line[]): Line[] {
  const words = lines
    .map((line) => ({ ...line, text: line.text.replace(/[♪♫]/g, "").trim() }))
    .filter((line) => line.text !== "");
  const result: Line[] = [];
  for (let i = 0; i < words.length; i++) {
    const word = words[i]!;
    const closer = CLOSERS[word.text[0]!];
    if (closer) {
      const last = words.slice(i, i + MAX_REMARK_WORDS).findIndex(({ text }, k) =>
        (k > 0 || text.length > 1) && text.replace(/[.,!?;:]+$/, "").endsWith(closer));
      if (last >= 0) {
        i += last;
        continue;
      }
    }
    // A lone dash or ">>" is not a word.
    if (/[\p{L}\p{N}%&]/u.test(word.text)) result.push(word);
  }
  return result;
}

/**
 * Turns the lines into words with times in the source. Times in the silence
 * that filled a window are not real speech. Word times can overlap or be empty,
 * so they are put in order, and an empty one is left for the repair.
 */
export function toWords(lines: Line[], windows: Window[], durationMs: number): TranscriptInputWord[] {
  const placed = lines.flatMap((line) => {
    const index = Math.floor(line.start / WINDOW_MS);
    const window = windows[index];
    if (!window) return [];
    const shift = window.fromMs - index * WINDOW_MS;
    const limit = Math.min(window.toMs, durationMs);
    const start = line.start + shift;
    return start < limit ? [{ ...line, start, end: Math.min(line.end + shift, limit) }] : [];
  });
  const words: TranscriptInputWord[] = [];
  let floor = 0;
  for (const { text, start, end } of spoken(placed)) {
    const startMs = Math.max(start, floor);
    if (startMs >= durationMs) break;
    const endMs = end > startMs ? end : null;
    floor = endMs ?? startMs + 1;
    // Should a line hold several words, their inner times are unknown. The
    // repair shares the time between them and marks them "interpolated".
    const parts = text.split(/\s+/);
    for (const [i, part] of parts.entries()) {
      words.push({
        text: part,
        startMs: i === 0 ? startMs : null,
        endMs: i === parts.length - 1 ? endMs : null,
        confidence: null,
        isFiller: isFiller(part),
      });
    }
  }
  return words;
}

const program = (settings: WhisperSettings) => {
  const file = settings.WHISPER_FFMPEG_PATH ?? settings.FFMPEG_PATH;
  // The job runs in its own folder, so a relative path must be resolved here.
  return /[\\/]/.test(file) ? path.resolve(file) : file;
};

function processError(error: unknown): unknown {
  if (!(error instanceof ProcessError)) return error;
  if (error.code === "aborted" || error.code === "timeout") return new SttError(error.code);
  if (/failed to (initialize|init) whisper/i.test(error.stderr)) return new SttError("bad_model");
  return new SttError("unavailable");
}

/** Fails with a named code if Whisper cannot run here. It runs no model. */
export async function checkWhisper(settings: WhisperSettings, signal?: AbortSignal): Promise<string> {
  const { WHISPER_MODEL: model } = settings;
  if (!model) throw new SttError("not_configured");
  const file = await stat(model).catch(() => null);
  if (!file?.isFile() || file.size === 0) throw new SttError("no_model");
  let banner = "";
  const help = await runProcess(program(settings), ["-h", "filter=whisper"], {
    timeoutMs: 30_000,
    onErrors: (text) => (banner = text),
    ...(signal ? { signal } : {}),
  }).catch((error: unknown) => {
    throw processError(error);
  });
  // FFmpeg 8 has the filter too, but cuts words in pieces ("in", "vo", "ices").
  if (!help.includes("Filter whisper") || /^ffmpeg version n?8\./m.test(banner)) throw new SttError("no_whisper_filter");
  return model;
}

export const whisper = async (
  env: WhisperSettings,
  { wav, durationMs, mode, signal }: Parameters<SttProvider>[1],
): ReturnType<SttProvider> => {
  if (mode !== "default") throw new SttError("unsupported_mode");
  const model = await checkWhisper(env, signal);
  const pcm = pcmOf(wav);
  const windows = planWindows(pcm);

  return withJobDirectory(async (directory) => {
    await writeFile(path.join(directory, INPUT), padded(pcm, windows));
    let errors = "";
    await runProcess(program(env), whisperArguments({ ...env, WHISPER_MODEL: model }), {
      cwd: directory,
      // Faces are looked for at the same time. Threads that wait must sleep, not spin.
      env: { OMP_WAIT_POLICY: "passive" },
      signal,
      timeoutMs: TIMEOUT_MS,
      onErrors: (text) => (errors = text),
    }).catch((error: unknown) => {
      throw processError(error);
    });
    // The filter only logs a failed transcription and ends well, which would
    // look like silence.
    if (/failed to process audio/i.test(errors)) throw new SttError("unavailable");
    const output = await readFile(path.join(directory, OUTPUT), "utf8").catch(() => {
      throw new SttError("invalid_response");
    });
    const lines = parseLines(output);
    const name = path.basename(model, path.extname(model));
    return {
      model: name,
      mode,
      providerRequestId: null,
      raw: { model: name, windows, lines },
      words: toWords(lines, windows, durationMs),
    };
  });
};
