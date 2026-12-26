import {
  MAX_DURATION_SECONDS,
  MAX_FILE_BYTES,
  type UploadTicket,
  videoExtension,
} from "./upload-rules";

export type UploadError =
  | "cancelled"
  | "empty"
  | "failed"
  | "rate_limited"
  | "signed_out"
  | "too_large"
  | "too_long"
  | "unsupported_type";

export type UploadResult =
  | { ok: true; projectId: string }
  | { ok: false; error: UploadError };

export interface PutOptions {
  url: string;
  file: File;
  contentType: string;
  signal: AbortSignal;
  onProgress: (fraction: number) => void;
}

interface Dependencies {
  apiFetch: (input: string, init: RequestInit) => Promise<Response>;
  /** Resolves with the HTTP status. Rejects if the network fails. */
  put: (options: PutOptions) => Promise<number>;
  /** Resolves to null if the browser cannot read this file. */
  readDuration: (file: File) => Promise<number | null>;
}

export async function checkFile(
  file: File,
  readDuration: Dependencies["readDuration"],
): Promise<UploadError | null> {
  if (!videoExtension(file.name)) return "unsupported_type";
  if (file.size === 0) return "empty";
  if (file.size > MAX_FILE_BYTES) return "too_large";
  // An unknown duration is not an error. Ingest measures every file.
  const duration = await readDuration(file);
  return duration !== null && duration > MAX_DURATION_SECONDS
    ? "too_long"
    : null;
}

/**
 * One upload that can be tried again. Every try gets a fresh signed URL, so an
 * expired one never blocks a retry, and all tries share one project.
 */
export function createUpload(
  file: File,
  { apiFetch, put, readDuration }: Dependencies,
  /** Who writes down the speech. Left out, the settings of the server decide. */
  sttProvider?: string,
) {
  let projectId: string | undefined;

  const requestTicket = (signal: AbortSignal) =>
    apiFetch("/api/uploads/presign", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        filename: file.name,
        contentLength: file.size,
        projectId,
        sttProvider,
      }),
      signal,
    });

  return async function run(
    signal: AbortSignal,
    onProgress: PutOptions["onProgress"],
    /** Called with the project before the file is sent. A code stops the upload. */
    prepare?: (projectId: string) => Promise<UploadError | null>,
  ): Promise<UploadResult> {
    const fail = (error: UploadError): UploadResult => ({
      ok: false,
      error: signal.aborted ? "cancelled" : error,
    });
    try {
      const invalid = await checkFile(file, readDuration);
      if (invalid || signal.aborted) return fail(invalid ?? "cancelled");

      let response = await requestTicket(signal);
      if (response.status === 404 && projectId) {
        // The project moved on or is gone. Start again with a new one.
        projectId = undefined;
        response = await requestTicket(signal);
      }
      if (response.status === 401) return fail("signed_out");
      if (response.status === 429) return fail("rate_limited");
      if (!response.ok) return fail("failed");
      const ticket = (await response.json()) as UploadTicket;
      projectId = ticket.projectId;
      const refused = (await prepare?.(projectId)) ?? null;
      if (refused) return fail(refused);

      const status = await put({
        url: ticket.uploadUrl,
        file,
        contentType: ticket.contentType,
        signal,
        onProgress,
      });
      return status === 200
        ? { ok: true, projectId: ticket.projectId }
        : fail("failed");
    } catch {
      return fail("failed");
    }
  };
}

/** Uses XMLHttpRequest, because fetch cannot report upload progress. */
export function putWithProgress(options: PutOptions): Promise<number> {
  const { url, file, contentType, signal, onProgress } = options;
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("aborted"));
    const request = new XMLHttpRequest();
    const abort = () => request.abort();
    signal.addEventListener("abort", abort);
    request.open("PUT", url);
    // Must equal the signed type. The browser sets the length itself.
    request.setRequestHeader("content-type", contentType);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => resolve(request.status);
    request.onerror = () => reject(new Error("network error"));
    request.onabort = () => reject(new Error("aborted"));
    request.onloadend = () => signal.removeEventListener("abort", abort);
    request.send(file);
  });
}

export function readVideoDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    const finish = (duration: number | null) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    const timer = setTimeout(() => finish(null), 5_000);
    video.preload = "metadata";
    // Some WebM recordings report Infinity.
    video.onloadedmetadata = () =>
      finish(Number.isFinite(video.duration) ? video.duration : null);
    video.onerror = () => finish(null);
    video.src = url;
  });
}
