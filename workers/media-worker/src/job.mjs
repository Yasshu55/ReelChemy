// How every kind of job names its problems.
import { DownloadError } from "./download.mjs";
import { MediaError } from "./probe.mjs";
import { ProcessError } from "./process.mjs";
import { SttError } from "./stt/index.mjs";
import { UploadError } from "./upload.mjs";

/** @typedef {"ingest" | "render"} JobKind */

export class JobError extends Error {
  /** @param {JobKind} kind @param {string} code */
  constructor(kind, code) {
    super(`${kind} ${code}`);
    this.name = "JobError";
    this.kind = kind;
    this.code = code;
  }
}

/** @type {[new (code: never) => Error & { code: string }, string][]} */
const ERROR_PREFIXES = [
  [MediaError, "media"],
  [DownloadError, "download"],
  [ProcessError, "process"],
  [UploadError, "upload"],
  [SttError, "stt"],
];

/**
 * A short code that is safe to store and show. Original messages can hold
 * signed URLs.
 *
 * @param {JobKind} kind
 * @param {unknown} error
 * @param {AbortSignal} signal
 */
export function errorCode(kind, error, signal) {
  if (signal.aborted) {
    const { reason } = signal;
    const late = reason instanceof Error && reason.message === "deadline";
    return late ? `${kind}_deadline` : `${kind}_stopped`;
  }
  if (error instanceof JobError) return `${error.kind}_${error.code}`;
  for (const [Type, prefix] of ERROR_PREFIXES) {
    if (error instanceof Type) return `${prefix}_${error.code}`;
  }
  return `${kind}_unexpected`;
}
