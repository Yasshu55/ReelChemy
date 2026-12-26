// Downloads one uploaded file, and only the exact version the web app checked.
import { createWriteStream } from "node:fs";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout } from "node:timers/promises";
import type { WorkerEnv } from "./env.ts";
import type { ReadableStream } from "node:stream/web";

export const MAX_SOURCE_BYTES = 524_288_000;

type DownloadErrorCode =
  | "url_not_allowed"
  | "invalid_source"
  | "source_changed"
  | "source_missing"
  | "url_expired"
  | "size_mismatch"
  | "download_failed"
  | "aborted";

export class DownloadError extends Error {
  readonly code: DownloadErrorCode;
  /** How long a busy server wants to be left alone. Undefined if it was not that. */
  readonly retryAfterMs: number | undefined;

  constructor(code: DownloadErrorCode, retryAfterMs?: number) {
    super(`download ${code}`);
    this.name = "DownloadError";
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

/** Signed URLs may point only at raw uploads in our own bucket. */
export function rawStoragePrefix(env: Pick<WorkerEnv, "R2_ACCOUNT_ID" | "R2_BUCKET">) {
  return `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/raw/`;
}

interface Source {
  /** signed GET that includes If-Match */
  url: string;
  /** as returned by the web app's HEAD */
  etag: string;
  bytes: number;
}

function codeFor(status: number): DownloadErrorCode {
  if (status === 412) return "source_changed";
  if (status === 404) return "source_missing";
  if (status === 403) return "url_expired";
  return "download_failed";
}

/** Compares the parsed address, so user info or ".." cannot disguise the host. */
function checkUrl(address: string, allowedPrefix: string) {
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url?.href.startsWith(allowedPrefix)) {
    throw new DownloadError("url_not_allowed");
  }
  return url;
}

/**
 * @param destination a new file. The caller deletes its folder.
 * @returns the size
 */
async function save(url: URL, destination: string, { headers, maxBytes, check, signal }: {
  headers: Record<string, string>;
  maxBytes: number;
  check: (headers: Headers) => DownloadErrorCode | null;
  signal: AbortSignal;
}): Promise<number> {
  try {
    const response = await fetch(url, {
      headers: { ...headers, "accept-encoding": "identity" },
      redirect: "manual",
      signal,
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      const isBusy = response.status === 429 || response.status === 503;
      throw new DownloadError(codeFor(response.status), isBusy ? (Number(response.headers.get("retry-after")) || 0) * 1_000 : undefined);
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
      Readable.fromWeb(response.body as ReadableStream),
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

const MAX_ATTEMPTS = 3;
const FIRST_WAIT_MS = 2_000;
/** Longer than this no video waits for one clip. */
const MAX_WAIT_MS = 30_000;

/**
 * Downloads a file that anyone can read, from one of a few hosts. A redirect
 * is refused, because it could lead anywhere. A busy server is asked again,
 * after the time it names.
 *
 * @param destination a new file. The caller deletes its folder.
 */
export async function downloadPublic(
  address: string,
  destination: string,
  { hosts, userAgent, maxBytes, signal }: { hosts: readonly string[]; userAgent: string; maxBytes: number; signal: AbortSignal },
): Promise<void> {
  const url = URL.canParse(address) ? new URL(address) : null;
  const isAllowed = url?.protocol === "https:" && hosts.includes(url.host) && url.username === "" && url.password === "";
  if (!url || !isAllowed) throw new DownloadError("url_not_allowed");
  for (let attempt = 1; ; attempt += 1) {
    try {
      await save(url, destination, {
        headers: { "user-agent": userAgent },
        maxBytes,
        check: (headers) => (Number(headers.get("content-length") ?? 0) > maxBytes ? "size_mismatch" : null),
        signal,
      });
      return;
    } catch (error) {
      if (!(error instanceof DownloadError) || error.retryAfterMs === undefined || attempt >= MAX_ATTEMPTS) throw error;
      const wait = Math.max(error.retryAfterMs, FIRST_WAIT_MS * 2 ** (attempt - 1));
      if (wait > MAX_WAIT_MS) throw error;
      await setTimeout(wait, undefined, { signal }).catch(() => {
        throw new DownloadError("aborted");
      });
    }
  }
}

/** @param destination a new file. The caller deletes its folder. */
export async function downloadSource(
  source: Source,
  destination: string,
  options: { allowedPrefix: string; signal: AbortSignal },
): Promise<void> {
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
 * @param address signed GET
 * @param destination a new file. The caller deletes its folder.
 */
export async function downloadStored(
  address: string,
  destination: string,
  options: { allowedPrefix: string; maxBytes: number; signal: AbortSignal },
): Promise<void> {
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
