// Stores a finished file in the bucket, once. An existing object is never
// replaced, so everything that was already served stays the same.
import { openAsBlob } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

const ATTEMPT_TIMEOUT_MS = 180_000;
const RETRY_DELAYS_MS = [500, 2_000];

/** @typedef {"url_not_allowed" | "output_exists" | "url_expired" | "failed" | "aborted"} UploadErrorCode */

export class UploadError extends Error {
  /** @param {UploadErrorCode} code */
  constructor(code) {
    super(`upload ${code}`);
    this.name = "UploadError";
    this.code = code;
  }
}

/** @param {number} status @returns {UploadErrorCode} */
function codeFor(status) {
  if (status === 412) return "output_exists";
  return status === 403 ? "url_expired" : "failed";
}

/**
 * @param {Pick<import("./env.mjs").WorkerEnv, "R2_ACCOUNT_ID" | "R2_BUCKET">} env
 * @param {string} file
 * @param {object} target
 * @param {string} target.key the only object that may be written
 * @param {string} target.url signed PUT for that key. The web app must sign
 *   exactly these headers: the content type, and "if-none-match: *".
 * @param {string} target.contentType
 * @param {{ signal: AbortSignal, delays?: number[] }} options
 * @returns {Promise<void>}
 */
export async function uploadOnce(env, file, target, options) {
  const { signal, delays = RETRY_DELAYS_MS } = options;
  const { key, contentType } = target;
  const url = URL.canParse(target.url) ? new URL(target.url) : null;
  const allowed = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${key}`;
  if (!url || url.origin + url.pathname !== allowed) {
    throw new UploadError("url_not_allowed");
  }
  // Read from disk while sending, with a known length. R2 needs the length.
  const body = await openAsBlob(file);
  for (let attempt = 0; ; attempt += 1) {
    let status = 0;
    try {
      const response = await fetch(url, {
        method: "PUT",
        headers: { "content-type": contentType, "if-none-match": "*" },
        body,
        redirect: "manual",
        signal: AbortSignal.any([signal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)]),
      });
      status = response.status;
      await response.body?.cancel();
    } catch {
      // Network error, timeout or abort. The message could hold the signed URL.
    }
    if (status === 200) return;
    // The answer to an earlier attempt got lost, but its file arrived. Only
    // this job knows the key.
    if (status === 412 && attempt > 0) return;
    if (signal.aborted) throw new UploadError("aborted");
    const delay = delays[attempt];
    const retryable = status === 0 || status === 429 || status >= 500;
    if (!retryable || delay === undefined) throw new UploadError(codeFor(status));
    await sleep(delay, undefined, { signal }).catch(() => {
      throw new UploadError("aborted");
    });
  }
}
