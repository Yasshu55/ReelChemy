// Checks and runs one job, the same way on this machine and in the cloud.
import { z } from "zod";
import { createIngestHandler } from "./ingest.mjs";
import { createRenderHandler } from "./render.mjs";
import { sendCallback } from "./transport.mjs";

const MAX_JOB_SECONDS = 60 * 60;

const JobSchema = z.looseObject({
  jobId: z.uuid(),
  kind: z.enum(["ingest", "render"]),
  callbackUrl: z.url(),
  deadline: z.iso.datetime(),
});

/** @typedef {z.infer<typeof JobSchema>} Job */
/**
 * @typedef {object} JobContext
 * @property {AbortSignal} signal aborts at the job's deadline or on shutdown
 * @property {(event: Record<string, unknown>) => Promise<void>} send
 */
/** @typedef {(job: Job, context: JobContext) => Promise<void>} JobHandler */
/** @typedef {Partial<Record<Job["kind"], JobHandler>>} JobHandlers */

/** @param {Buffer} body */
export function parseJob(body) {
  try {
    return JobSchema.safeParse(JSON.parse(body.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

/** @param {import("./env.mjs").WorkerEnv} env @returns {Required<JobHandlers>} */
export const createHandlers = (env) => ({
  ingest: createIngestHandler(env),
  render: createRenderHandler(env),
});

/**
 * @param {import("./env.mjs").WorkerEnv} env
 * @param {Job} job
 * @returns {[number, string] | null} why it must not run
 */
export function refuseJob(env, job) {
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
 * @param {import("./env.mjs").WorkerEnv} env
 * @param {Job} job
 * @param {JobHandler} handler
 * @param {AbortController} controller aborting it stops the job
 * @returns {Promise<string>} one line for the log
 */
export async function runJob(env, job, handler, controller) {
  const timer = setTimeout(
    () => controller.abort(new Error("deadline")),
    Date.parse(job.deadline) - Date.now(),
  );
  try {
    await handler(job, {
      signal: controller.signal,
      send: (event) => sendCallback(env, job, event),
    });
    return `${job.kind} ${job.jobId} finished`;
  } catch (error) {
    // Messages can hold signed URLs, so log only the kind of error.
    return `${job.kind} ${job.jobId} failed: ${error instanceof Error ? error.name : "unknown"}`;
  } finally {
    clearTimeout(timer);
  }
}
