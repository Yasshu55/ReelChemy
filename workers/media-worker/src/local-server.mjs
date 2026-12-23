// Runs jobs on this machine. Listens on loopback only. The web app sends a
// signed job, gets 202 at once, and hears the result through a callback.
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseWorkerEnv } from "./env.mjs";
import { createIngestHandler } from "./ingest.mjs";
import { createRenderHandler } from "./render.mjs";
import {
  MAX_CLOCK_SKEW_SECONDS,
  sendCallback,
  verifySignature,
} from "./transport.mjs";

const MAX_BODY_BYTES = 2_000_000;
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

/**
 * @param {import("node:http").IncomingMessage} request
 * @returns {Promise<Buffer | null>} null if the body is too large
 */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    // Read an oversized body to its end but drop it. Closing the connection
    // early would lose the answer. requestTimeout limits how long this takes.
    if (size > MAX_BODY_BYTES) chunks.length = 0;
    else chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks);
}

/** @param {Buffer} body */
function parseJob(body) {
  try {
    return JobSchema.safeParse(JSON.parse(body.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {import("./env.mjs").WorkerEnv} options.env
 * @param {JobHandlers} options.handlers
 * @param {(message: string) => void} [options.log]
 */
export function createWorkerServer({ env, handlers, log = console.log }) {
  /** @type {Map<string, AbortController>} */
  const running = new Map();
  /** Accepted signatures and when they stop being valid. @type {Map<string, number>} */
  const seen = new Map();

  /**
   * @param {Job} job
   * @param {JobHandler} handler
   */
  async function run(job, handler) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(new Error("deadline")),
      Date.parse(job.deadline) - Date.now(),
    );
    running.set(job.jobId, controller);
    try {
      await handler(job, {
        signal: controller.signal,
        send: (event) => sendCallback(env, job, event),
      });
      log(`${job.kind} ${job.jobId} finished`);
    } catch (error) {
      // Messages can hold signed URLs, so log only the kind of error.
      log(`${job.kind} ${job.jobId} failed: ${error instanceof Error ? error.name : "unknown"}`);
    } finally {
      clearTimeout(timer);
      running.delete(job.jobId);
    }
  }

  /**
   * @param {import("node:http").IncomingMessage} request
   * @returns {Promise<[number, string]>}
   */
  async function handle(request) {
    const { method = "", url = "" } = request;
    if (method === "GET" && url === "/health") return [200, "ok"];
    if (!/^\/jobs\/(ingest|render)$/.test(url)) return [404, "not_found"];
    if (method !== "POST") return [405, "method_not_allowed"];
    const body = await readBody(request);
    if (!body) return [413, "body_too_large"];

    const message = verifySignature(env.WORKER_DISPATCH_KEY, {
      method,
      path: url,
      body,
      header: (name) => {
        const value = request.headers[name];
        return typeof value === "string" ? value : null;
      },
    });
    if (!message) return [401, "unauthorized"];

    const job = parseJob(body);
    if (!job || job.jobId !== message.jobId || url !== `/jobs/${job.kind}`) {
      return [400, "invalid_job"];
    }
    // Results go to the configured web app and nowhere else.
    const approved = `${env.APP_ORIGIN}/api/webhooks/worker/${job.kind}`;
    if (job.callbackUrl !== approved) return [403, "callback_not_allowed"];
    const remaining = Date.parse(job.deadline) - Date.now();
    if (remaining <= 0 || remaining > MAX_JOB_SECONDS * 1000) {
      return [400, "invalid_deadline"];
    }
    const handler = handlers[job.kind];
    if (!handler) return [501, "not_implemented"];

    // A repeated message must not start the job twice, even after it finished.
    const now = Date.now();
    for (const [signature, until] of seen) {
      if (until < now) seen.delete(signature);
    }
    if (running.has(job.jobId) || seen.has(message.signature)) {
      return [202, "already_accepted"];
    }
    seen.set(message.signature, now + 2 * MAX_CLOCK_SKEW_SECONDS * 1000);
    void run(job, handler);
    return [202, "accepted"];
  }

  const server = createServer((request, response) => {
    handle(request)
      .catch(() => /** @type {[number, string]} */ ([400, "bad_request"]))
      .then(([status, result]) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify({ result }));
      });
  });
  server.requestTimeout = 15_000;
  server.on("close", () => {
    for (const controller of running.values()) {
      controller.abort(new Error("shutdown"));
    }
  });
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const envFile = path.resolve(import.meta.dirname, "../../../.env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const env = parseWorkerEnv(process.env);
  const handlers = {
    ingest: createIngestHandler(env),
    render: createRenderHandler(env),
  };
  const server = createWorkerServer({ env, handlers });
  server.on("error", (error) => {
    console.error(`Worker could not start: ${error.message}`);
    process.exit(1);
  });
  server.listen(env.WORKER_PORT, "127.0.0.1", () => {
    console.log(`Worker ready on http://127.0.0.1:${env.WORKER_PORT}`);
  });
}
