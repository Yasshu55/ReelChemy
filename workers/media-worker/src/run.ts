// Checks and runs one job, the same way on this machine and in the cloud.
import { z } from "zod";
import { createAssetHandler } from "./asset.ts";
import { createCutoutHandler } from "./cutout/job.ts";
import { createFramesHandler } from "./frames.ts";
import { createIngestHandler } from "./ingest.ts";
import { createGraphicHandler } from "./graphic/job.ts";
import { errorCode } from "./job.ts";
import { createReferenceHandler } from "./reference/job.ts";
import { createRenderHandler } from "./render.ts";
import { createStillsHandler } from "./stills.ts";
import { log, seconds } from "./log.ts";
import { sendCallback } from "./transport.ts";
import type { WorkerEnv } from "./env.ts";

const MAX_JOB_SECONDS = 60 * 60;

const JobSchema = z.looseObject({
  jobId: z.uuid(),
  kind: z.enum(["ingest", "render", "asset", "cutout", "stills", "frames", "reference", "graphic"]),
  callbackUrl: z.url(),
  deadline: z.iso.datetime(),
});

export type Job = z.infer<typeof JobSchema>;
export interface JobContext {
  /** aborts at the job's deadline or on shutdown */
  signal: AbortSignal;
  send: (event: Record<string, unknown>) => Promise<void>;
}
export type JobHandler = (job: Job, context: JobContext) => Promise<void>;
export type JobHandlers = Partial<Record<Job["kind"], JobHandler>>;

export function parseJob(body: Buffer) {
  try {
    return JobSchema.safeParse(JSON.parse(body.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

export const createHandlers = (env: WorkerEnv): Required<JobHandlers> => ({
  ingest: createIngestHandler(env),
  render: createRenderHandler(env),
  asset: createAssetHandler(env),
  cutout: createCutoutHandler(env),
  stills: createStillsHandler(env),
  frames: createFramesHandler(env),
  reference: createReferenceHandler(env),
  graphic: createGraphicHandler(env),
});

/** @returns why it must not run */
export function refuseJob(env: WorkerEnv, job: Job): [number, string] | null {
  // Results go to the configured web app and nowhere else.
  const approved = `${env.APP_ORIGIN}/api/webhooks/worker/${job.kind}`;
  if (job.callbackUrl !== approved) return [403, "callback_not_allowed"];
  const remaining = Date.parse(job.deadline) - Date.now();
  if (remaining <= 0 || remaining > MAX_JOB_SECONDS * 1000) {
    return [400, "invalid_deadline"];
  }
  return null;
}

/**
 * Runs a job until it ends or its deadline passes. Never throws.
 *
 * @param controller aborting it stops the job
 * @returns one line for the log
 */
export async function runJob(
  env: WorkerEnv,
  job: Job,
  handler: JobHandler,
  controller: AbortController,
): Promise<string> {
  const timer = setTimeout(
    () => controller.abort(new Error("deadline")),
    Date.parse(job.deadline) - Date.now(),
  );
  const startedAt = Date.now();
  log("job", `${job.kind} ${job.jobId.slice(0, 8)}: started`);
  try {
    await handler(job, {
      signal: controller.signal,
      send: (event) => sendCallback(env, job, event),
    });
    return `${job.kind} ${job.jobId} finished after ${seconds(Date.now() - startedAt)}`;
  } catch (error) {
    // Messages can hold signed URLs, so log only the code that is also stored.
    return `${job.kind} ${job.jobId} failed: ${errorCode(job.kind, error, controller.signal)}`;
  } finally {
    clearTimeout(timer);
  }
}
