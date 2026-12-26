// Runs one ingest job, SPEC.md §7.1: check the upload, make the files the
// editor plays, find the pauses, then transcribe. Everything that can fail for
// free happens before the paid transcription.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { analyzeAudio } from "./analysis.ts";
import { downloadSource, rawStoragePrefix } from "./download.ts";
import { errorCode, JobError } from "./job.ts";
import { findPeople } from "./faces/index.ts";
import { log, megabytes, seconds } from "./log.ts";
import { createMaster } from "./master.ts";
import { probeMedia } from "./probe.ts";
import { withJobDirectory } from "./process.ts";
import { transcribe } from "./stt/index.ts";
import { uploadOnce } from "./upload.ts";
import type { Analysis, SeenShot, Transcript } from "@reelchemy/edl";
import type { WorkerEnv } from "./env.ts";
import type { Job, JobContext, JobHandler } from "./run.ts";

/** What the web app sends, besides the fields local-server.ts checks. */
const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  source: z.object({ url: z.url(), etag: z.string(), bytes: z.int() }),
  /** Signed for the keys that outputKeys returns. */
  outputs: z.object({ masterUrl: z.url(), audioUrl: z.url() }),
  stt: z.object({
    provider: z.enum(["deepgram", "sarvam", "whisper"]),
    mode: z.enum(["default", "transcribe", "codemix", "translit", "verbatim"]),
    /** The provider's job from an earlier attempt, if it reported one. */
    batchId: z.string().nullable(),
  }),
});
type IngestInput = z.infer<typeof InputSchema>;

// A type, not an interface: it is sent as a plain record.
type IngestResult = {
  durationMs: number;
  /** How long the transcription took. It is a part of the whole time. */
  transcribeMs: number;
  frames: number;
  /** The size of the master. */
  picture: { width: number; height: number };
  /** Where the camera cuts, and where the faces are. */
  shots: SeenShot[];
  playbackKey: string;
  audioKey: string;
  analysis: Analysis;
  transcript: Transcript;
  /** private. Never send it to a browser. */
  transcriptRaw: unknown;
};

/**
 * What the web app hears. "batch" may come once, before the result. The first
 * "succeeded" or "failed" is final.
 */
export type IngestEvent =
  | { type: "batch"; batchId: string }
  | ({ type: "succeeded"; latencyMs: number } & IngestResult)
  | { type: "failed"; latencyMs: number; errorCode: string };

/** Each attempt has its own keys, so a retry never touches earlier files. */
export function outputKeys(projectId: string, jobId: string) {
  const folder = `derived/${projectId}/${jobId}`;
  return { playbackKey: `${folder}/master.mp4`, audioKey: `${folder}/audio.wav` };
}

async function ingest(
  env: WorkerEnv,
  job: Job,
  { signal, send }: JobContext,
): Promise<IngestResult> {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("ingest", "invalid_job");
  const { jobId, projectId, source, outputs, stt } = input;
  // A job may read only its own project's upload.
  if (!new URL(source.url).pathname.includes(`/${projectId}.`)) {
    throw new JobError("ingest", "invalid_job");
  }
  const { playbackKey, audioKey } = outputKeys(projectId, jobId);

  return withJobDirectory(async (directory) => {
    const file = path.join(directory, "source");
    await downloadSource(source, file, {
      allowedPrefix: rawStoragePrefix(env),
      signal,
    });
    const info = await probeMedia(env, file, { signal });
    const { durationMs } = info;
    log("ingest", `downloaded ${megabytes(source.bytes)}, ${seconds(durationMs)} long, now making the working copy`);
    const master = await createMaster(env, file, info, directory, { signal });
    // Takes a while, so it goes on beside the upload and the transcription.
    const stop = new AbortController();
    const shots = findPeople(env, master, durationMs, { signal: AbortSignal.any([signal, stop.signal]) }).catch((error: unknown) => {
      if (!stop.signal.aborted && !signal.aborted) console.warn(`faces were not looked for: ${error instanceof Error ? error.message : "unknown"}`);
      // Nobody is known to be anywhere, so the video is shown whole.
      return [{ startMs: 0, endMs: durationMs, faces: [] }];
    });
    try {
      const analysis = await analyzeAudio(env, master.audioFile, durationMs, {
        signal,
      });
      await uploadOnce(
        env,
        master.masterFile,
        { key: playbackKey, url: outputs.masterUrl, contentType: "video/mp4" },
        { signal },
      );
      await uploadOnce(
        env,
        master.audioFile,
        { key: audioKey, url: outputs.audioUrl, contentType: "audio/wav" },
        { signal },
      );
      log("ingest", `working copy stored, ${master.picture.width}x${master.picture.height}`);

      const transcribing = performance.now();
      const { transcript, raw } = await transcribe(env, stt.provider, {
        wav: new Uint8Array(await readFile(master.speechFile)),
        durationMs,
        mode: stt.mode,
        signal,
        jobId,
        batchId: stt.batchId,
        // The provider starts, and bills, only after the web app has this ID.
        onBatchId: (batchId) => {
          const event: IngestEvent = { type: "batch", batchId };
          return send(event).catch(() => {
            throw new JobError("ingest", "callback_failed");
          });
        },
      });
      const transcribeMs = Math.round(performance.now() - transcribing);
      return {
        durationMs,
        transcribeMs,
        frames: master.frames,
        picture: master.picture,
        shots: await shots,
        playbackKey,
        audioKey,
        analysis,
        transcript,
        transcriptRaw: raw,
      };
    } finally {
      // Its programs must end before the folder is deleted.
      stop.abort();
      await shots;
    }
  });
}

/**
 * The handler for createWorkerServer. It always tries to report an ending, and
 * its temporary files are already deleted when it does.
 */
export function createIngestHandler(env: WorkerEnv): JobHandler {
  return async (job, context) => {
    const started = performance.now();
    const latencyMs = () => Math.round(performance.now() - started);
    try {
      const result = await ingest(env, job, context);
      context.signal.throwIfAborted();
      const event: IngestEvent = { type: "succeeded", latencyMs: latencyMs(), ...result };
      await context.send(event).catch(() => {
        throw new JobError("ingest", "callback_failed");
      });
    } catch (error) {
      const event: IngestEvent = {
        type: "failed",
        latencyMs: latencyMs(),
        errorCode: errorCode("ingest", error, context.signal),
      };
      await context.send(event);
      throw error;
    }
  };
}
