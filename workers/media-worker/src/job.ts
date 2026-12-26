// How every kind of job names its problems.
import { DownloadError } from "./download.ts";
import { MusicError } from "./music.ts";
import { PictureError } from "./picture.ts";
import { MediaError } from "./probe.ts";
import { ProcessError } from "./process.ts";
import { SttError } from "./stt/index.ts";
import { UploadError } from "./upload.ts";

type JobKind = "ingest" | "render" | "asset" | "cutout" | "stills" | "frames" | "reference" | "graphic";

export class JobError extends Error {
  readonly kind: JobKind;
  readonly code: string;

  constructor(kind: JobKind, code: string) {
    super(`${kind} ${code}`);
    this.name = "JobError";
    this.kind = kind;
    this.code = code;
  }
}

const ERROR_PREFIXES: [new (code: never) => Error & { code: string }, string][] = [
  [MediaError, "media"],
  [PictureError, "picture"],
  [MusicError, "music"],
  [DownloadError, "download"],
  [ProcessError, "process"],
  [UploadError, "upload"],
  [SttError, "stt"],
];

/**
 * A short code that is safe to store and show. Original messages can hold
 * signed URLs.
 */
export function errorCode(kind: JobKind, error: unknown, signal: AbortSignal) {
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
