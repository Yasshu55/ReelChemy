// Signed messages between the web app and this worker, SPEC.md §6.3.
// apps/web/src/lib/webhook.ts implements the same format. Change both together.
import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { WorkerEnv } from "./env.ts";

export const MAX_CLOCK_SKEW_SECONDS = 300;
const CALLBACK_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [500, 2_000];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export interface Message {
  method: string;
  path: string;
  jobId: string;
  /** Unix seconds */
  timestamp: string;
  /** exact bytes as sent */
  body: Uint8Array;
}

/** @param key 32 bytes in base64url */
function mac(key: string, { method, path, jobId, timestamp, body }: Message) {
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

/** @returns null if not authentic and recent */
export function verifySignature(
  key: string,
  { method, path, body, header }: {
    method: string;
    path: string;
    body: Uint8Array;
    header: (name: string) => string | null;
  },
): { jobId: string; signature: string } | null {
  const jobId = header("x-worker-job") ?? "";
  const timestamp = header("x-worker-timestamp") ?? "";
  const signature = header("x-worker-signature") ?? "";
  if (!UUID.test(jobId) || !/^\d{10}$/.test(timestamp)) return null;
  if (!/^[0-9a-f]{64}$/.test(signature)) return null;
  const age = Math.abs(Date.now() / 1000 - Number(timestamp));
  if (age > MAX_CLOCK_SKEW_SECONDS) return null;
  const expected = mac(key, { method, path, jobId, timestamp, body });
  return timingSafeEqual(expected, Buffer.from(signature, "hex"))
    ? { jobId, signature }
    : null;
}

export class CallbackError extends Error {
  readonly status: number;

  /** @param status zero without an answer. 409 means the job is over */
  constructor(status: number) {
    super(`callback failed with status ${status}`);
    this.name = "CallbackError";
    this.status = status;
  }
}

/**
 * Reports an event for a job. The web app accepts duplicates, so this retries
 * network and server errors, signing again each time.
 *
 * @param job already checked by the server
 */
export async function sendCallback(
  env: WorkerEnv,
  job: { jobId: string; callbackUrl: string },
  event: Record<string, unknown>,
  options: { fetch?: typeof fetch; delays?: number[] } = {},
): Promise<void> {
  const { fetch: send = fetch, delays = RETRY_DELAYS_MS } = options;
  const body = Buffer.from(JSON.stringify({ ...event, jobId: job.jobId }));
  const { pathname: path } = new URL(job.callbackUrl);
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    try {
      const response = await send(job.callbackUrl, {
        method: "POST",
        headers: signedHeaders(env.WORKER_CALLBACK_KEY, {
          method: "POST",
          path,
          jobId: job.jobId,
          body,
        }),
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS),
      });
      status = response.status;
      await response.body?.cancel();
    } catch {
      // Network error or timeout. Status stays 0.
    }
    if (status >= 200 && status < 300) return;
    const delay = delays[attempt];
    const retryable = status === 0 || status === 429 || status >= 500;
    if (!retryable || delay === undefined) {
      throw new CallbackError(status);
    }
    await sleep(delay);
  }
}
