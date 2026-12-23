// What every speech provider shares: the contract, its errors and one safe way
// to call an HTTP API.

/** @typedef {import("@reelchemy/edl").TranscriptInputWord} InputWord */
/** @typedef {import("@reelchemy/edl").Transcript["mode"]} SttMode */

/**
 * @typedef {object} SttRequest
 * @property {Uint8Array<ArrayBuffer>} wav 16 kHz mono WAV from createMaster
 * @property {number} durationMs
 * @property {SttMode} mode
 * @property {AbortSignal} signal
 * @property {string} jobId
 */

/**
 * @typedef {object} SttResult
 * @property {string} model
 * @property {SttMode} mode the mode that was used
 * @property {string | null} providerRequestId
 * @property {unknown} raw the vendor's answer, for private storage only
 * @property {InputWord[]} words times may be missing. index.mjs repairs them.
 */

/**
 * Sends sound to one vendor and converts its answer.
 *
 * @callback SttProvider
 * @param {import("../env.mjs").WorkerEnv} env
 * @param {SttRequest} request
 * @param {typeof fetch} send
 * @returns {Promise<SttResult>}
 */

/**
 * @typedef {"not_configured" | "unsupported_mode" | "unauthorized" | "out_of_credit" | "rate_limited" | "rejected" | "unavailable" | "timeout" | "aborted" | "invalid_response" | "bad_timing"} SttErrorCode
 */

/** Never holds the vendor's message, which could repeat the key or the text. */
export class SttError extends Error {
  /** @param {SttErrorCode} code */
  constructor(code) {
    super(`stt ${code}`);
    this.name = "SttError";
    this.code = code;
  }
}

const MAX_RESPONSE_BYTES = 4_000_000;
/** Vendor clocks may run slightly past the measured end. */
const END_TOLERANCE_MS = 250;

/** @param {number} status @returns {SttErrorCode} */
function codeFor(status) {
  if (status === 401 || status === 403) return "unauthorized";
  if (status === 402) return "out_of_credit";
  if (status === 429) return "rate_limited";
  return status >= 500 ? "unavailable" : "rejected";
}

/**
 * Calls a vendor once and returns its JSON. It never retries, because a call
 * that seems to have failed may already have been billed.
 *
 * @param {typeof fetch} send
 * @param {string} url
 * @param {RequestInit & { signal: AbortSignal, timeoutMs: number }} options
 * @returns {Promise<unknown>}
 */
export async function requestJson(send, url, { signal, timeoutMs, ...init }) {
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
    try {
      return JSON.parse(text + decoder.decode());
    } catch {
      throw new SttError("invalid_response");
    }
  } catch (error) {
    if (error instanceof SttError) throw error;
    if (signal.aborted) throw new SttError("aborted");
    throw new SttError(timeout.aborted ? "timeout" : "unavailable");
  }
}

/**
 * Converts vendor seconds to integer ms, once. A word may end or begin a little
 * past the measured end. That time is trimmed, or left for repair.
 *
 * @param {number | null | undefined} start
 * @param {number | null | undefined} end
 * @param {number} durationMs
 * @returns {{ startMs: number | null, endMs: number | null }}
 */
export function toTimes(start, end, durationMs) {
  /** @param {number | null | undefined} value */
  const ms = (value) =>
    value === null || value === undefined ? null : Math.round(value * 1000);
  const startMs = ms(start);
  let endMs = ms(end);
  if (Math.max(startMs ?? 0, endMs ?? 0) > durationMs + END_TOLERANCE_MS) {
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
