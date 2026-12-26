// Signed messages between this app and the worker, SPEC.md §6.3.
// workers/media-worker/src/transport.ts implements the same format. Change
// both together. transport.test.ts runs them against each other.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { z } from "zod";
import type { WebEnv } from "./env";
import { HttpError } from "./http";
import { log, short } from "./log";

const MAX_CLOCK_SKEW_SECONDS = 300;
/** A minute of word timings plus raw vendor JSON stays far below this. */
const MAX_BODY_BYTES = 5_000_000;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

interface Message {
  method: string;
  path: string;
  jobId: string;
  /** Unix seconds. */
  timestamp: string;
  /** Exact bytes as sent. */
  body: Uint8Array;
}

function mac(key: string, message: Message): Buffer {
  const { method, path, jobId, timestamp, body } = message;
  return createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`reelchemy-v1\n${timestamp}\n${method}\n${path}\n${jobId}\n`)
    .update(body)
    .digest();
}

export function signedHeaders(
  key: string,
  message: Omit<Message, "timestamp">,
): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    "content-type": "application/json",
    "x-worker-job": message.jobId,
    "x-worker-timestamp": timestamp,
    "x-worker-signature": mac(key, { ...message, timestamp }).toString("hex"),
  };
}

async function readBytes(request: Request): Promise<Buffer> {
  const tooLarge = () => new HttpError(413, "body_too_large");
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) {
    throw tooLarge();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel();
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/**
 * Call first in every worker webhook, before any database access. Returns the
 * event only if the worker signed it, recently, for this path and job.
 */
export async function readWorkerEvent<T extends { jobId: string }>(
  request: Request,
  env: Pick<WebEnv, "WORKER_CALLBACK_KEY">,
  schema: z.ZodType<T>,
): Promise<T> {
  const jobId = request.headers.get("x-worker-job") ?? "";
  const timestamp = request.headers.get("x-worker-timestamp") ?? "";
  const signature = request.headers.get("x-worker-signature") ?? "";
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (
    !UUID.test(jobId) ||
    !/^\d{10}$/.test(timestamp) ||
    !/^[0-9a-f]{64}$/.test(signature) ||
    age > MAX_CLOCK_SKEW_SECONDS
  ) {
    throw new HttpError(401, "unauthorized");
  }
  const body = await readBytes(request);
  const expected = mac(env.WORKER_CALLBACK_KEY, {
    method: request.method,
    path: new URL(request.url).pathname,
    jobId,
    timestamp,
    body,
  });
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) {
    throw new HttpError(401, "unauthorized");
  }

  let value: unknown;
  try {
    value = JSON.parse(body.toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_event");
  }
  const event = schema.safeParse(value).data;
  if (event?.jobId !== jobId) throw new HttpError(400, "invalid_event");
  if ("type" in event && (event.type === "succeeded" || event.type === "failed")) {
    const reason = "errorCode" in event ? `, ${String(event.errorCode)}` : "";
    log("worker", `${new URL(request.url).pathname.split("/").at(-1)} ${short(jobId)}: ${event.type}${reason}`);
  }
  return event;
}
