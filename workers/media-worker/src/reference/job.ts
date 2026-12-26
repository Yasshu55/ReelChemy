// Reads one reference video for the web app (SPEC.md §6.10). The pictures go
// to storage in one file, and everything else to the callback.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { downloadSource, rawStoragePrefix } from "../download.ts";
import type { WorkerEnv } from "../env.ts";
import { framesKey } from "../frames.ts";
import { errorCode, JobError } from "../job.ts";
import { withJobDirectory } from "../process.ts";
import type { Job, JobContext, JobHandler } from "../run.ts";
import type { StillsFile } from "../stills.ts";
import { uploadOnce } from "../upload.ts";
import { readReference, type ReferenceReading } from "./index.ts";

const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  /** The style that is to be made. The upload has its name. */
  styleId: z.uuid(),
  source: z.object({ url: z.url(), etag: z.string(), bytes: z.int() }),
  /** Signed for the key that framesKey returns. */
  outputUrl: z.url(),
  stt: z.object({
    provider: z.enum(["deepgram", "sarvam", "whisper"]),
    mode: z.enum(["default", "transcribe", "codemix", "translit", "verbatim"]),
  }),
});

/** What the web app hears. The first one is final. */
export type ReferenceEvent =
  | ({ type: "succeeded"; latencyMs: number } & Omit<ReferenceReading, "pictures">)
  | { type: "failed"; latencyMs: number; errorCode: string };

async function read(env: WorkerEnv, job: Job, { signal }: JobContext): Promise<Omit<ReferenceReading, "pictures">> {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("reference", "invalid_job");
  const { jobId, projectId, styleId, source, outputUrl, stt } = input;
  if (!new URL(source.url).pathname.includes(`/${styleId}.`)) throw new JobError("reference", "invalid_job");
  return withJobDirectory(async (directory) => {
    const file = path.join(directory, "source");
    await downloadSource(source, file, { allowedPrefix: rawStoragePrefix(env), signal });
    const { pictures, ...reading } = await readReference(env, file, directory, { stt, jobId, signal });
    const output = path.join(directory, "frames.json");
    await writeFile(output, JSON.stringify({ stills: pictures } satisfies StillsFile));
    await uploadOnce(env, output, { key: framesKey(projectId, jobId), url: outputUrl, contentType: "application/json" }, { signal });
    return reading;
  });
}

export function createReferenceHandler(env: WorkerEnv): JobHandler {
  return async (job, context) => {
    const started = performance.now();
    const latencyMs = () => Math.round(performance.now() - started);
    try {
      const result = await read(env, job, context);
      context.signal.throwIfAborted();
      const event: ReferenceEvent = { type: "succeeded", latencyMs: latencyMs(), ...result };
      await context.send(event).catch(() => {
        throw new JobError("reference", "callback_failed");
      });
    } catch (error) {
      const event: ReferenceEvent = { type: "failed", latencyMs: latencyMs(), errorCode: errorCode("reference", error, context.signal) };
      await context.send(event);
      throw error;
    }
  };
}
