// Downloads one uploaded file, and only the exact version the web app checked.
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const MAX_SOURCE_BYTES = 104_857_600;

/** @typedef {"url_not_allowed" | "invalid_source" | "source_changed" | "source_missing" | "url_expired" | "size_mismatch" | "download_failed" | "aborted"} DownloadErrorCode */

export class DownloadError extends Error {
  /** @param {DownloadErrorCode} code */
  constructor(code) {
    super(`download ${code}`);
    this.name = "DownloadError";
    this.code = code;
  }
}

/**
 * Signed URLs may point only at raw uploads in our own bucket.
 *
 * @param {Pick<import("./env.mjs").WorkerEnv, "R2_ACCOUNT_ID" | "R2_BUCKET">} env
 */
export function rawStoragePrefix(env) {
  return `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/raw/`;
}

/**
 * @typedef {object} Source
 * @property {string} url signed GET that includes If-Match
 * @property {string} etag as returned by the web app's HEAD
 * @property {number} bytes
 */

/** @param {number} status @returns {DownloadErrorCode} */
function codeFor(status) {
  if (status === 412) return "source_changed";
  if (status === 404) return "source_missing";
  if (status === 403) return "url_expired";
  return "download_failed";
}

/**
 * Compares the parsed address, so user info or ".." cannot disguise the host.
 *
 * @param {string} address
 * @param {string} allowedPrefix
 */
function checkUrl(address, allowedPrefix) {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url?.href.startsWith(allowedPrefix)) {
    throw new DownloadError("url_not_allowed");
  }
  return url;
}

/**
 * @param {URL} url
 * @param {string} destination a new file. The caller deletes its folder.
 * @param {object} options
 * @param {Record<string, string>} options.headers
 * @param {number} options.maxBytes
 * @param {(headers: Headers) => DownloadErrorCode | null} options.check
 * @param {AbortSignal} options.signal
 * @returns {Promise<number>} the size
 */
async function save(url, destination, { headers, maxBytes, check, signal }) {
  try {
    const response = await fetch(url, {
      headers: { ...headers, "accept-encoding": "identity" },
      redirect: "manual",
      signal,
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw new DownloadError(codeFor(response.status));
    }
    const problem = check(response.headers);
    if (problem) {
      await response.body.cancel();
      throw new DownloadError(problem);
    }

    let received = 0;
    const count = new Transform({
      transform(chunk, _encoding, done) {
        received += chunk.length;
        if (received > maxBytes) done(new DownloadError("size_mismatch"));
        else done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(
        /** @type {import("node:stream/web").ReadableStream} */ (response.body),
      ),
      count,
      createWriteStream(destination, { flags: "wx" }),
      { signal },
    );
    return received;
  } catch (error) {
    if (signal.aborted) throw new DownloadError("aborted");
    if (error instanceof DownloadError) throw error;
    // The original message can contain the signed URL.
    throw new DownloadError("download_failed");
  }
}

/**
 * @param {Source} source
 * @param {string} destination a new file. The caller deletes its folder.
 * @param {{ allowedPrefix: string, signal: AbortSignal }} options
 * @returns {Promise<void>}
 */
export async function downloadSource(source, destination, options) {
  const { allowedPrefix, signal } = options;
  const { etag, bytes } = source;
  const url = checkUrl(source.url, allowedPrefix);
  if (
    !/^"[\w-]+"$/.test(etag) ||
    !Number.isInteger(bytes) ||
    bytes < 1 ||
    bytes > MAX_SOURCE_BYTES
  ) {
    throw new DownloadError("invalid_source");
  }
  const received = await save(url, destination, {
    headers: { "if-match": etag },
    maxBytes: bytes,
    check: (headers) => {
      if (headers.get("etag") !== etag) return "source_changed";
      const length = headers.get("content-length");
      return length !== null && Number(length) !== bytes ? "size_mismatch" : null;
    },
    signal,
  });
  if (received !== bytes) throw new DownloadError("size_mismatch");
}

/**
 * Downloads one of our own files. Those are written once, so any copy is the
 * right one, but it must be complete.
 *
 * @param {string} address signed GET
 * @param {string} destination a new file. The caller deletes its folder.
 * @param {{ allowedPrefix: string, maxBytes: number, signal: AbortSignal }} options
 * @returns {Promise<void>}
 */
export async function downloadStored(address, destination, options) {
  const { allowedPrefix, maxBytes, signal } = options;
  let expected = -1;
  const received = await save(checkUrl(address, allowedPrefix), destination, {
    headers: {},
    maxBytes,
    check: (headers) => {
      expected = Number(headers.get("content-length") ?? -1);
      return expected > maxBytes ? "size_mismatch" : null;
    },
    signal,
  });
  if (expected >= 0 && received !== expected) throw new DownloadError("size_mismatch");
}
