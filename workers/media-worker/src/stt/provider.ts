// What every speech provider shares: the contract, its errors and one safe way
// to call an HTTP API.
import type { Transcript, TranscriptInputWord } from "@reelchemy/edl";
import type { WorkerEnv } from "../env.ts";

type InputWord = TranscriptInputWord;
type SttMode = Transcript["mode"];

export interface SttRequest {
  /** 16 kHz mono WAV from createMaster */
  wav: Uint8Array<ArrayBuffer>;
  durationMs: number;
  mode: SttMode;
  signal: AbortSignal;
  jobId: string;
  /**
   * the vendor's job from an earlier attempt.
   * Pass it on a retry, or the retry is billed again.
   */
  batchId?: string | null;
  /**
   * must save the ID.
   * Called before the vendor's job starts. Only Sarvam uses batches.
   */
  onBatchId?: (batchId: string) => Promise<void>;
}

interface SttResult {
  model: string;
  /** the mode that was used */
  mode: SttMode;
  providerRequestId: string | null;
  /** the vendor's answer, for private storage only */
  raw: unknown;
  /** times may be missing. index.ts repairs them. */
  words: InputWord[];
}

/** Sends sound to one vendor and converts its answer. */
export type SttProvider = (
  env: WorkerEnv,
  request: SttRequest,
  send: typeof fetch,
) => Promise<SttResult>;

type SttErrorCode =
  | "not_configured"
  // Whisper only: it runs here.
  | "no_model"
  | "bad_model"
  | "no_whisper_filter"
  | "unsupported_mode"
  | "unauthorized"
  | "out_of_credit"
  | "rate_limited"
  | "rejected"
  | "unavailable"
  | "timeout"
  | "aborted"
  | "invalid_response"
  | "bad_timing";

/** Never holds the vendor's message, which could repeat the key or the text. */
export class SttError extends Error {
  readonly code: SttErrorCode;

  constructor(code: SttErrorCode) {
    super(`stt ${code}`);
    this.name = "SttError";
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 4_000_000;
/** Vendor clocks may run slightly past the measured end. */
const END_TOLERANCE_MS = 250;

function codeFor(status: number): SttErrorCode {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 402) return "out_of_credit";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "unavailable" : "rejected";
}

/**
 * Calls a vendor once and returns its answer as text. It never retries, because a call
 * that seems to have failed may already have been billed.
 */
export async function requestText(
  send: typeof fetch,
  url: string,
  { signal, timeoutMs, ...init }: RequestInit & { signal: AbortSignal; timeoutMs: number },
): Promise<string> {
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const response = await send(url, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.any([signal, timeout]),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new SttError(codeFor(response.status));
    }
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new SttError("invalid_response");
      text += decoder.decode(chunk, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    if (error instanceof SttError) throw error;
    if (signal.aborted) throw new SttError("aborted");
    throw new SttError(timeout.aborted ? "timeout" : "unavailable");
  }
}

/** The same, for a JSON answer. */
export async function requestJson(...request: Parameters<typeof requestText>): Promise<unknown> {
  const text = await requestText(...request);
  try {
    return JSON.parse(text);
  } catch {
    throw new SttError("invalid_response");
  }
}

const FILLERS = new Set(["uh", "um"]);

/**
 * Only the exact words "uh" and "um", in any case. Punctuation around the word
 * does not count.
 */
export function isFiller(token: string) {
  const word = token.replace(/^\p{P}+|\p{P}+$/gu, "");
  return FILLERS.has(word.toLowerCase());
}

/**
 * Converts vendor seconds to integer ms, once. A word that the end of the video
 * cuts off can be given an end more than a second later, which is trimmed. A
 * word that begins well after the end means that the times are wrong.
 */
export function toTimes(
  start: number | null | undefined,
  end: number | null | undefined,
  durationMs: number,
): { startMs: number | null; endMs: number | null } {
  const ms = (value: number | null | undefined) =>
    value === null || value === undefined ? null : Math.round(value * 1000);
  const startMs = ms(start);
  let endMs = ms(end);
  if ((startMs ?? endMs ?? 0) > durationMs + END_TOLERANCE_MS) {
    throw new SttError("invalid_response");
  }
  if (startMs !== null && startMs >= durationMs) {
    return { startMs: null, endMs: null };
  }
  if (endMs !== null) endMs = Math.min(endMs, durationMs);
  // A word cannot take no time. Keep its start and let the repair find an end.
  if (startMs !== null && endMs === startMs) endMs = null;
  return { startMs, endMs };
}
