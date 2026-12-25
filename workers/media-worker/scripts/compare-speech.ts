// Compares Whisper on this machine with a stored transcript of the same audio:
//   node scripts/compare-speech.ts <audio.wav> <reference.json>
// It needs WHISPER_MODEL, here or in .env.local. It calls no paid service.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseWorkerEnv } from "../src/env.ts";
import { runProcess, withJobDirectory } from "../src/process.ts";
import { transcribe } from "../src/stt/index.ts";

interface Word {
  text: string;
  startMs: number;
}

/** A word as compared: no case and no punctuation. Marks stay, for Hindi. */
const plain = (text: string) => text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/**
 * Lines up two lists with the fewest changes. `errors` counts substitutions,
 * insertions and deletions. `pairs` are the words that are the same in both.
 */
export function alignWords(reference: Word[], heard: Word[]) {
  const a = reference.map((word) => ({ ...word, text: plain(word.text) })).filter((word) => word.text);
  const b = heard.map((word) => ({ ...word, text: plain(word.text) })).filter((word) => word.text);
  const cost = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  const at = (i: number, j: number) => cost[i]![j]!;
  const changed = (i: number, j: number) => (a[i - 1]!.text === b[j - 1]!.text ? 0 : 1);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      cost[i]![j] = Math.min(at(i - 1, j - 1) + changed(i, j), at(i - 1, j) + 1, at(i, j - 1) + 1);
    }
  }
  const pairs: [Word, Word][] = [];
  for (let i = a.length, j = b.length; i > 0 && j > 0; ) {
    if (at(i, j) === at(i - 1, j - 1) + changed(i, j)) {
      if (changed(i, j) === 0) pairs.unshift([a[i - 1]!, b[j - 1]!]);
      i--;
      j--;
    } else if (at(i, j) === at(i - 1, j) + 1) i--;
    else j--;
  }
  return { errors: at(a.length, b.length), words: a.length, pairs };
}

/** The value that this share of the list does not exceed. `null` for an empty list. */
export function percentile(values: number[], share: number): number | null {
  const sorted = [...values].sort((a, b) => a - b);
  if (share === 0.5 && sorted.length % 2 === 0 && sorted.length > 0) {
    return (sorted[sorted.length / 2 - 1]! + sorted[sorted.length / 2]!) / 2;
  }
  return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)] ?? null;
}

export function measure(reference: Word[], heard: Word[]) {
  const { errors, words, pairs } = alignWords(reference, heard);
  const differences = pairs.map(([a, b]) => Math.abs(a.startMs - b.startMs));
  return {
    wordErrorRate: words === 0 ? null : errors / words,
    matched: pairs.length,
    medianStartMs: percentile(differences, 0.5),
    p95StartMs: percentile(differences, 0.95),
  };
}

const ReferenceSchema = z.object({
  words: z.array(z.object({ text: z.string(), startMs: z.number() })),
});

async function main([audio, referenceFile]: string[]) {
  if (!audio || !referenceFile) throw new Error("Usage: node scripts/compare-speech.ts <audio.wav> <reference.json>");
  const envFile = path.resolve(import.meta.dirname, "../../../.env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = parseWorkerEnv(process.env);
  const reference = ReferenceSchema.parse(JSON.parse(await readFile(referenceFile, "utf8")));
  const signal = new AbortController().signal;

  // Any audio file is first made into what the providers get.
  const wav = await withJobDirectory(async (directory) => {
    const file = path.join(directory, "speech.wav");
    await runProcess(env.FFMPEG_PATH, [
      "-hide_banner", "-nostdin", "-loglevel", "error", "-i", `file:${path.resolve(audio)}`,
      "-vn", "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", "-f", "wav", file,
    ], { timeoutMs: 120_000 });
    return new Uint8Array(await readFile(file));
  });
  // The header is small against the sound, and 32 bytes are one ms.
  const durationMs = Math.floor((wav.length - 44) / 32);

  const started = performance.now();
  const { transcript } = await transcribe(env, "whisper", { wav, durationMs, mode: "default", signal, jobId: "compare" });
  const seconds = (performance.now() - started) / 1000;

  const result = measure(reference.words, transcript.words);
  const ms = (value: number | null) => (value === null ? "-" : `${Math.round(value)} ms`);
  console.log(`model             ${transcript.model}`);
  console.log(`words             ${transcript.words.length} heard, ${reference.words.length} in the reference, ${result.matched} the same`);
  console.log(`word error rate   ${result.wordErrorRate === null ? "-" : `${(result.wordErrorRate * 100).toFixed(1)} %`}`);
  console.log(`word starts       median ${ms(result.medianStartMs)}, 95th percentile ${ms(result.p95StartMs)} apart`);
  console.log(`time taken        ${seconds.toFixed(1)} s for ${(durationMs / 1000).toFixed(1)} s of audio`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "unknown problem");
    process.exitCode = 1;
  });
}
