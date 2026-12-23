// Lets the web app use the local AI tool in development. Listens on loopback
// only, and answers only requests signed with the worker's dispatch key.
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseWorkerEnv } from "../src/env.mjs";
import { MAX_CLOCK_SKEW_SECONDS, verifySignature } from "../src/transport.mjs";
import { assertLocalCliAllowed, createLocalCliProvider, LocalCliError } from "./local-cli.mjs";

const MAX_BODY_BYTES = 1_000_000;
const MAX_AT_ONCE = 2;

const RequestSchema = z.strictObject({
  jobId: z.uuid(),
  model: z.string(),
  system: z.string(),
  messages: z
    .array(z.strictObject({ role: z.enum(["user", "assistant"]), content: z.string() }))
    .min(1),
});

/**
 * @param {import("node:http").IncomingMessage} request
 * @returns {Promise<Buffer | null>} null if the body is too large
 */
async function readBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) chunks.length = 0;
    else chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks);
}

/** @param {Buffer} body */
function parse(body) {
  try {
    return RequestSchema.safeParse(JSON.parse(body.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {object} options
 * @param {import("../src/env.mjs").WorkerEnv} options.env
 * @param {import("./local-cli.mjs").LocalCliProvider} options.provider
 * @param {(message: string) => void} [options.log]
 */
export function createCliServer({ env, provider, log = console.log }) {
  assertLocalCliAllowed(env);
  let running = 0;
  /** Accepted signatures and when they stop being valid. @type {Map<string, number>} */
  const seen = new Map();

  /**
   * @param {import("node:http").IncomingMessage} request
   * @param {AbortSignal} signal
   * @returns {Promise<[number, object]>}
   */
  async function handle(request, signal) {
    const { method = "", url = "" } = request;
    if (method === "GET" && url === "/health") return [200, { result: "ok" }];
    if (url !== "/llm") return [404, { error: "not_found" }];
    if (method !== "POST") return [405, { error: "method_not_allowed" }];
    const body = await readBody(request);
    if (!body) return [413, { error: "body_too_large" }];
    const message = verifySignature(env.WORKER_DISPATCH_KEY, {
      method,
      path: url,
      body,
      header: (name) => {
        const value = request.headers[name];
        return typeof value === "string" ? value : null;
      },
    });
    const now = Date.now();
    for (const [signature, until] of seen) if (until < now) seen.delete(signature);
    if (!message || seen.has(message.signature)) return [401, { error: "unauthorized" }];
    seen.set(message.signature, now + 2 * MAX_CLOCK_SKEW_SECONDS * 1000);

    const input = parse(body);
    if (!input || input.jobId !== message.jobId) return [400, { error: "invalid_request" }];
    if (running >= MAX_AT_ONCE) return [429, { error: "llm_limited" }];
    running += 1;
    try {
      const { model, system, messages } = input;
      return [200, await provider.generate({ model, system, messages, signal })];
    } catch (error) {
      const known = error instanceof LocalCliError ? error : new LocalCliError("llm_unavailable");
      log(`Local AI call failed. ${known.message}`);
      return [502, { error: known.code, ...(known.usage ? { usage: known.usage } : {}) }];
    } finally {
      running -= 1;
    }
  }

  const server = createServer((request, response) => {
    // Stops the program when the web app gives up or the server closes.
    const controller = new AbortController();
    response.on("close", () => controller.abort());
    handle(request, controller.signal)
      .catch(() => /** @type {[number, object]} */ ([400, { error: "bad_request" }]))
      .then(([status, result]) => {
        response.writeHead(status, { "content-type": "application/json" });
        response.end(JSON.stringify(result));
      });
  });
  server.requestTimeout = 15_000;
  return server;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const envFile = path.resolve(import.meta.dirname, "../../../.env.local");
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    const env = parseWorkerEnv(process.env);
    const server = createCliServer({ env, provider: createLocalCliProvider(env) });
    server.on("error", (error) => {
      console.error(`Local AI server could not start: ${error.message}`);
      process.exit(1);
    });
    server.listen(env.LOCAL_CLI_PORT, "127.0.0.1", () => {
      console.log(`Local AI ready on http://127.0.0.1:${env.LOCAL_CLI_PORT}`);
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Local AI server could not start");
    process.exitCode = 1;
  }
}
