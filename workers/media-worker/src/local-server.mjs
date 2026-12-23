// Runs jobs on this machine. Listens on loopback only. The web app sends a
// signed job, gets 202 at once, and hears the result through a callback.
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWorkerEnv } from "./env.mjs";
import { createHandlers, parseJob, refuseJob, runJob } from "./run.mjs";
import { MAX_CLOCK_SKEW_SECONDS, verifySignature } from "./transport.mjs";

const MAX_BODY_BYTES = 2_000_000;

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

/**
 * @param {object} options
 * @param {import("./env.mjs").WorkerEnv} options.env
 * @param {import("./run.mjs").JobHandlers} options.handlers
 * @param {(message: string) => void} [options.log]
 */
export function createWorkerServer({ env, handlers, log = console.log }) {
  /** @type {Map<string, AbortController>} */
  const running = new Map();
  /** Accepted signatures and when they stop being valid. @type {Map<string, number>} */
  const seen = new Map();

  /**
   * @param {import("./run.mjs").Job} job
   * @param {import("./run.mjs").JobHandler} handler
   */
  async function run(job, handler) {
    const controller = new AbortController();
    running.set(job.jobId, controller);
    log(await runJob(env, job, handler, controller));
    running.delete(job.jobId);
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
    const refused = refuseJob(env, job);
    if (refused) return refused;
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
  const server = createWorkerServer({ env, handlers: createHandlers(env) });
  server.on("error", (error) => {
    console.error(`Worker could not start: ${error.message}`);
    process.exit(1);
  });
  server.listen(env.WORKER_PORT, "127.0.0.1", () => {
    console.log(`Worker ready on http://127.0.0.1:${env.WORKER_PORT}`);
  });
}
