// Runs one ingest job, SPEC.md §7.1: check the upload, make the files the
// editor plays, find the pauses, then transcribe. Everything that can fail for
// free happens before the paid transcription.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { analyzeAudio } from "./analysis.mjs";
import { DownloadError, downloadSource, rawStoragePrefix } from "./download.mjs";
import { createMaster } from "./master.mjs";
import { MediaError, probeMedia } from "./probe.mjs";
import { ProcessError, withJobDirectory } from "./process.mjs";
import { SttError, transcribe } from "./stt/index.mjs";
import { UploadError, uploadOnce } from "./upload.mjs";

/** What the web app sends, besides the fields local-server.mjs checks. */
const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  source: z.object({ url: z.url(), etag: z.string(), bytes: z.int() }),
  /** Signed for the keys that outputKeys returns. */
  outputs: z.object({ masterUrl: z.url(), audioUrl: z.url() }),
  stt: z.object({
    provider: z.enum(["deepgram", "sarvam"]),
    mode: z.enum(["default", "transcribe", "codemix", "translit", "verbatim"]),
    /** The provider's job from an earlier attempt, if it reported one. */
    batchId: z.string().nullable(),
  }),
});
/** @typedef {z.infer<typeof InputSchema>} IngestInput */

/**
 * @typedef {object} IngestResult
 * @property {number} durationMs
 * @property {number} frames
 * @property {string} playbackKey
 * @property {string} audioKey
 * @property {import("@reelchemy/edl").Analysis} analysis
 * @property {import("@reelchemy/edl").Transcript} transcript
 * @property {unknown} transcriptRaw private. Never send it to a browser.
 */
/**
 * What the web app hears. "batch" may come once, before the result. The first
 * "succeeded" or "failed" is final.
 *
 * @typedef {{ type: "batch", batchId: string }
 *   | { type: "succeeded", latencyMs: number } & IngestResult
 *   | { type: "failed", latencyMs: number, errorCode: string }} IngestEvent
 */

/**
 * Each attempt has its own keys, so a retry never touches earlier files.
 *
 * @param {string} projectId
 * @param {string} jobId
 */
export function outputKeys(projectId, jobId) {
  const folder = `derived/${projectId}/${jobId}`;
  return { playbackKey: `${folder}/master.mp4`, audioKey: `${folder}/audio.wav` };
}

class IngestError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(`ingest ${code}`);
    this.name = "IngestError";
    this.code = code;
  }
}

/** @type {[new (code: never) => Error & { code: string }, string][]} */
const ERROR_PREFIXES = [
  [MediaError, "media"],
  [DownloadError, "download"],
  [ProcessError, "process"],
  [UploadError, "upload"],
  [SttError, "stt"],
  [IngestError, "ingest"],
];

/**
 * A short code that is safe to store and show. Original messages can hold
 * signed URLs.
 *
 * @param {unknown} error
 * @param {AbortSignal} signal
 */
function errorCode(error, signal) {
  if (signal.aborted) {
    const { reason } = signal;
    const late = reason instanceof Error && reason.message === "deadline";
    return late ? "ingest_deadline" : "ingest_stopped";
  }
  for (const [Type, prefix] of ERROR_PREFIXES) {
    if (error instanceof Type) return `${prefix}_${error.code}`;
  }
  return "ingest_unexpected";
}

/**
 * @param {import("./env.mjs").WorkerEnv} env
 * @param {import("./local-server.mjs").Job} job
 * @param {import("./local-server.mjs").JobContext} context
 * @returns {Promise<IngestResult>}
 */
async function ingest(env, job, { signal, send }) {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new IngestError("invalid_job");
  const { jobId, projectId, source, outputs, stt } = input;
  // A job may read only its own project's upload.
  if (!new URL(source.url).pathname.includes(`/${projectId}.`)) {
    throw new IngestError("invalid_job");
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
    const master = await createMaster(env, file, info, directory, { signal });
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

    const { transcript, raw } = await transcribe(env, stt.provider, {
      wav: new Uint8Array(await readFile(master.speechFile)),
      durationMs,
      mode: stt.mode,
      signal,
      jobId,
      batchId: stt.batchId,
      // The provider starts, and bills, only after the web app has this ID.
      onBatchId: (batchId) => {
        /** @type {IngestEvent} */
        const event = { type: "batch", batchId };
        return send(event).catch(() => {
          throw new IngestError("callback_failed");
        });
      },
    });
    return {
      durationMs,
      frames: master.frames,
      playbackKey,
      audioKey,
      analysis,
      transcript,
      transcriptRaw: raw,
    };
  });
}

/**
 * The handler for createWorkerServer. It always tries to report an ending, and
 * its temporary files are already deleted when it does.
 *
 * @param {import("./env.mjs").WorkerEnv} env
 * @returns {import("./local-server.mjs").JobHandler}
 */
export function createIngestHandler(env) {
  return async (job, context) => {
    const started = performance.now();
    const latencyMs = () => Math.round(performance.now() - started);
    try {
      const result = await ingest(env, job, context);
      context.signal.throwIfAborted();
      /** @type {IngestEvent} */
      const event = { type: "succeeded", latencyMs: latencyMs(), ...result };
      await context.send(event).catch(() => {
        throw new IngestError("callback_failed");
      });
    } catch (error) {
      /** @type {IngestEvent} */
      const event = {
        type: "failed",
        latencyMs: latencyMs(),
        errorCode: errorCode(error, context.signal),
      };
      await context.send(event);
      throw error;
    }
  };
}
