// Measures a reference video of one of our own styles, on this computer
// (SPEC.md §6.10), as the app does it for the videos of its users:
//   pnpm styles:reference studio-cards References/one.mp4 --stt deepgram
// It only prints the numbers, unless told more:
//   --stt     reads the speech (deepgram and sarvam cost money). Captions can
//             only be measured with it.
//   --write   puts the numbers into styles/<style>/measures.json
//   --store   keeps 4 to 6 stills in the private bucket, for the check that
//             compares an edit with its reference
// No model is asked. The video itself goes nowhere but to the speech provider,
// and never into the repository.
import { existsSync } from "node:fs";
import { stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { themeStillsKey } from "../apps/web/src/lib/style-stills.ts";
import { presignUpload, type R2Settings } from "../apps/web/src/lib/r2.ts";
import { describeMeasures, type ReferenceMeasures, StyleSchema } from "../packages/edl/src/index.ts";
import { parseWorkerEnv, type WorkerEnv } from "../workers/media-worker/src/env.ts";
import { withJobDirectory } from "../workers/media-worker/src/process.ts";
import { pickStills, readReference, type SpeechChoice } from "../workers/media-worker/src/reference/index.ts";
import { STYLE_FOLDERS, updateStyles } from "./styles.ts";

const MOST_STILLS = 6;
const UPLOAD_TIMEOUT_MS = 60_000;
const PROVIDERS = ["deepgram", "sarvam", "whisper"] as const;

function readStorage(env: Record<string, string | undefined>): R2Settings | undefined {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } = env;
  return R2_ACCOUNT_ID && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET ? { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET } : undefined;
}

export interface Options {
  style: string;
  video: string;
  stt: SpeechChoice | null;
  write: boolean;
  store: boolean;
}

export function readOptions(args: string[]): Options {
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { stt: { type: "string" }, write: { type: "boolean", default: false }, store: { type: "boolean", default: false } } });
  const [style, video, ...more] = positionals;
  if (style === undefined || video === undefined || more.length > 0) throw new Error("Name a style and a video: pnpm styles:reference studio-cards References/one.mp4");
  if (!StyleSchema.shape.id.safeParse(style).success) throw new Error("The style must be the name of a folder in styles/");
  const provider = PROVIDERS.find((name) => name === values.stt);
  if (values.stt !== undefined && !provider) throw new Error("--stt must be deepgram, sarvam or whisper");
  return { style, video: path.resolve(video), stt: provider ? { provider, mode: provider === "sarvam" ? "transcribe" : "default" } : null, write: values.write, store: values.store };
}

interface Tools {
  env: WorkerEnv;
  storage?: R2Settings;
  send?: typeof fetch;
  folder?: string;
}

/** @returns the numbers, and what was done with them */
export async function analyze({ style, video, stt, write, store }: Options, { env, storage, send = fetch, folder = STYLE_FOLDERS }: Tools): Promise<{ measures: ReferenceMeasures; done: string[] }> {
  if (!existsSync(path.join(folder, style, "style.json"))) throw new Error(`There is no style styles/${style}`);
  if (!(await stat(video).catch(() => null))?.isFile()) throw new Error(`There is no video ${video}`);
  if (store && !storage) throw new Error("--store needs the settings of the bucket");
  const { measures, frames, pictures } = await withJobDirectory((directory) =>
    readReference(env, video, directory, { stt, jobId: crypto.randomUUID(), signal: new AbortController().signal }),
  );
  const done: string[] = [];
  if (write) {
    const file = path.join(folder, style, "measures.json");
    await writeFile(file, `${JSON.stringify(measures, null, 2)}\n`);
    done.push(`Written: ${file}`);
  }
  if (store && storage) {
    const stills = pickStills(frames, MOST_STILLS).map((index) => pictures[index]!);
    const body = Buffer.from(JSON.stringify({ stills }));
    const url = await presignUpload(storage, { key: themeStillsKey(style), contentType: "application/json", contentLength: body.length });
    const response = await send(url, { method: "PUT", headers: { "content-type": "application/json" }, body, redirect: "manual", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
    if (response.status !== 200) throw new Error(`The bucket refused the stills (${response.status})`);
    done.push(`Stored: ${stills.length} stills in ${themeStillsKey(style)}`);
  }
  return { measures, done };
}

export const describeResult = (measures: ReferenceMeasures) =>
  [...describeMeasures(measures), ...(measures.captions ? [] : ["- The captions were not measured. Either there are none, no speech was read, or no line of print follows it."]), JSON.stringify(measures, null, 2)].join("\n");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const envFile = path.resolve(import.meta.dirname, "../.env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  try {
    const options = readOptions(process.argv.slice(2));
    const storage = options.store ? readStorage(process.env) : undefined;
    const { measures, done } = await analyze(options, { env: parseWorkerEnv(process.env), ...(storage ? { storage } : {}) });
    console.log([describeResult(measures), ...done].join("\n"));
    if (options.write) {
      const { problems } = await updateStyles();
      if (problems.length > 0) throw new Error(`The styles were not updated:\n${problems.join("\n")}`);
    }
  } catch (error) {
    // A fetch error can hold a signed address in its cause, so only the message is shown.
    console.error(error instanceof Error ? error.message : "It did not work");
    process.exitCode = 1;
  }
}
