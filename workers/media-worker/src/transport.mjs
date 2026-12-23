// Signed messages between the web app and this worker, SPEC.md §6.3.
// apps/web/src/lib/webhook.ts implements the same format. Change both together.
import { createHmac, timingSafeEqual } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

export const MAX_CLOCK_SKEW_SECONDS = 300;
const CALLBACK_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [500, 2_000];
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/**
 * @typedef {object} Message
 * @property {string} method
 * @property {string} path
 * @property {string} jobId
 * @property {string} timestamp Unix seconds
 * @property {Uint8Array} body exact bytes as sent
 */

/**
 * @param {string} key 32 bytes in base64url
 * @param {Message} message
 */
function mac(key, { method, path, jobId, timestamp, body }) {
  return createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`reelchemy-v1\n${timestamp}\n${method}\n${path}\n${jobId}\n`)
    .update(body)
    .digest();
}

/**
 * @param {string} key
 * @param {Omit<Message, "timestamp">} message
 * @returns {Record<string, string>}
 */
export function signedHeaders(key, message) {
  const timestamp = String(Math.floor(Date.now() / 1000));
  return {
    "content-type": "application/json",
    "x-worker-job": message.jobId,
    "x-worker-timestamp": timestamp,
    "x-worker-signature": mac(key, { ...message, timestamp }).toString("hex"),
  };
}

/**
 * @param {string} key
 * @param {{ method: string, path: string, body: Uint8Array, header: (name: string) => string | null }} request
 * @returns {{ jobId: string, signature: string } | null} null if not authentic and recent
 */
export function verifySignature(key, { method, path, body, header }) {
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
  /** @param {number} status zero without an answer. 409 means the job is over */
  constructor(status) {
    super(`callback failed with status ${status}`);
    this.name = "CallbackError";
    this.status = status;
  }
}

/**
 * Reports an event for a job. The web app accepts duplicates, so this retries
 * network and server errors, signing again each time.
 *
 * @param {import("./env.mjs").WorkerEnv} env
 * @param {{ jobId: string, callbackUrl: string }} job already checked by the server
 * @param {Record<string, unknown>} event
 * @param {{ fetch?: typeof fetch, delays?: number[] }} [options]
 * @returns {Promise<void>}
 */
export async function sendCallback(env, job, event, options = {}) {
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
