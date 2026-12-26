// Lets the web app use the local AI tool in development. Listens on loopback
// only, and answers only requests signed with the worker's dispatch key.
import { existsSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { parseWorkerEnv, type WorkerEnv } from "../src/env.ts";
import { MAX_CLOCK_SKEW_SECONDS, verifySignature } from "../src/transport.ts";
import {
  assertLocalCliAllowed,
  createLocalCliProvider,
  EFFORTS,
  LocalCliError,
  type LocalCliProvider,
} from "./local-cli.ts";

/** Pictures come as base64. */
const MAX_BODY_BYTES = 24_000_000;
const MAX_AT_ONCE = 4;
/** The stills of a reference video, SPEC.md §6.10. */
const MAX_IMAGES = 40;
/** Above everything in apps/web/src/lib/llm/limits.ts. */
const MAX_OUTPUT_TOKENS = 64_000;
const MAX_TIME_MS = 900_000;
/** Node.js gives up on an answer that is silent for 300 s. */
const SIGN_OF_LIFE_MS = 15_000;

const RequestSchema = z.strictObject({
  jobId: z.uuid(),
  model: z.string(),
  effort: z.enum(EFFORTS),
  maxOutputTokens: z.int().min(1).max(MAX_OUTPUT_TOKENS),
  timeoutMs: z.int().min(1).max(MAX_TIME_MS),
  system: z.string(),
  messages: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        content: z.string(),
        images: z
          .array(z.strictObject({ type: z.enum(["image/png", "image/jpeg"]), base64: z.base64() }))
          .max(MAX_IMAGES)
          .optional(),
      }),
    )
    .min(1),
});

/** @returns null if the body is too large */
async function readBody(request: IncomingMessage): Promise<Buffer | null> {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) chunks.length = 0;
    else chunks.push(chunk);
  }
  return size > MAX_BODY_BYTES ? null : Buffer.concat(chunks);
}

function parse(body: Buffer) {
  try {
    return RequestSchema.safeParse(JSON.parse(body.toString("utf8"))).data ?? null;
  } catch {
    return null;
  }
}

export function createCliServer({ env, provider, log = console.log }: {
  env: WorkerEnv;
  provider: LocalCliProvider;
  log?: (message: string) => void;
}) {
  assertLocalCliAllowed(env);
  let running = 0;
  /** Accepted signatures and when they stop being valid. */
  const seen = new Map<string, number>();

  async function handle(request: IncomingMessage, signal: AbortSignal, onStart: () => void): Promise<[number, object]> {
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
      onStart();
      const { jobId: _, ...question } = input;
      return [200, await provider.generate({ ...question, signal })];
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
    let alive: NodeJS.Timeout | undefined;
    response.on("close", () => {
      clearInterval(alive);
      controller.abort();
    });
    /** From here on the status is 200, also for a failure. JSON may begin with spaces. */
    const onStart = () => {
      response.writeHead(200, { "content-type": "application/json" });
      response.write(" ");
      alive = setInterval(() => response.write(" "), SIGN_OF_LIFE_MS);
    };
    handle(request, controller.signal, onStart)
      .catch((): [number, object] => [400, { error: "bad_request" }])
      .then(([status, result]) => {
        clearInterval(alive);
        if (!response.headersSent) response.writeHead(status, { "content-type": "application/json" });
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
