// What the dashboard says about processing, and how it starts and follows it.
type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

const MESSAGES: Record<string, string> = {
  media_too_long: "This video is over 5 minutes.",
  media_no_audio: "This video has no sound.",
  media_no_video: "This file has no picture.",
  media_too_large_picture: "This video is larger than 4K.",
  media_too_many_frames: "This video has too many frames per second.",
  media_expired: "This video was deleted after 7 days. Please upload it again.",
  upload_missing: "The upload never finished. Please upload the video again.",
  stt_not_configured: "This speech provider is not set up.",
  stt_no_model: "The Whisper model file was not found.",
  stt_bad_model: "The Whisper model file could not be loaded.",
  stt_no_whisper_filter: "This computer's FFmpeg cannot run Whisper.",
  stt_unauthorized: "The speech provider did not accept its key.",
  stt_out_of_credit: "The speech provider is out of credit.",
  stt_invalid_response: "The speech provider sent an answer that could not be used.",
  ingest_deadline: "Processing took too long.",
  ingest_worker_unreachable: "The processing service is not running.",
  process_not_found: "The processing service could not find FFmpeg.",
  worker_unreachable: "The processing service is not running.",
  rate_limited: "Too many attempts. Please wait ten minutes.",
  signed_out: "Your session ended. Please sign in again.",
};

/** Trying again cannot help, because the file itself is the problem. */
const needsNewFile = (code: string) =>
  code.startsWith("media_") || code === "upload_missing";

export function describeFailure(code: string | null): {
  message: string;
  canRetry: boolean;
} {
  const message =
    MESSAGES[code ?? ""] ??
    (code?.startsWith("media_")
      ? "This file could not be read as a video."
      : "Processing failed.");
  return { message, canRetry: !needsNewFile(code ?? "") };
}

/** Resolves to null once processing has started, or to an error code. */
export async function startProcessing(
  apiFetch: ApiFetch,
  projectId: string,
): Promise<string | null> {
  try {
    const response = await apiFetch(`/api/projects/${projectId}/ingest`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    if (response.ok) return null;
    if (response.status === 401) return "signed_out";
    const { error } = (await response.json()) as { error?: string };
    // Another tab got there first.
    return error === "already_ready" ? null : (error ?? "failed");
  } catch {
    return "failed";
  }
}

export interface Progress {
  status: "uploading" | "ingesting" | "ready" | "failed";
  errorCode: string | null;
}

/** Resolves to null if it could not be read this time. */
export async function readProgress(
  apiFetch: ApiFetch,
  projectId: string,
): Promise<Progress | null> {
  try {
    const response = await apiFetch(`/api/projects/${projectId}`);
    if (response.status === 410) {
      return { status: "failed", errorCode: "media_expired" };
    }
    if (!response.ok) return null;
    const { status, errorCode } = (await response.json()) as Progress;
    return { status, errorCode };
  } catch {
    return null;
  }
}
