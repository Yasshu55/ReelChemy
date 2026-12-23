// Sarvam saaras:v4 with word timing, SPEC.md §7.2.
import { z } from "zod";
import { runBatch } from "./batch.mjs";
import { isFiller, requestJson, SttError, toTimes } from "./provider.mjs";

const MODEL = "saaras:v4";
/** Longer files must use the Batch API. */
const REST_MAX_MS = 30_000;
const REST_TIMEOUT_MS = 120_000;

/**
 * Only modes that return word times. "translate" does not. Only "verbatim" is
 * documented to keep filler words.
 */
const MODES = /** @type {const} */ ({
  default: "transcribe",
  transcribe: "transcribe",
  codemix: "codemix",
  translit: "translit",
  verbatim: "verbatim",
});

const time = z.number().nonnegative().nullish();
// The same for REST and for a Batch result file. Both count from the start of
// the whole file, so nothing is ever added to a time.
const ResponseSchema = z.object({
  request_id: z.string().min(1).nullish(),
  transcript: z.string(),
  words: z
    .array(z.object({ text: z.string().trim().min(1), start: time, end: time }))
    .nullish(),
});

/** @type {import("./provider.mjs").SttProvider} */
export async function sarvam(env, request, send) {
  const { wav, durationMs, signal } = request;
  if (!env.SARVAM_API_KEY) throw new SttError("not_configured");
  if (!Object.hasOwn(MODES, request.mode)) throw new SttError("unsupported_mode");
  const mode = MODES[request.mode];

  const headers = { "api-subscription-key": env.SARVAM_API_KEY };
  const parameters = {
    model: MODEL,
    mode,
    language_code: "unknown", // detect it
    timestamp_granularity: "word",
  };

  /** @type {string | null} */
  let batchId = null;
  /** @type {unknown} */
  let raw;
  if (durationMs <= REST_MAX_MS) {
    const body = new FormData();
    body.set("file", new Blob([wav], { type: "audio/wav" }), "speech.wav");
    for (const [name, value] of Object.entries(parameters)) body.set(name, value);
    raw = await requestJson(send, "https://api.sarvam.ai/speech-to-text", {
      method: "POST",
      headers,
      body,
      signal,
      timeoutMs: REST_TIMEOUT_MS,
    });
  } else {
    ({ batchId, raw } = await runBatch({
      send,
      headers,
      parameters,
      wav,
      signal,
      batchId: request.batchId ?? null,
      ...(request.onBatchId ? { onBatchId: request.onBatchId } : {}),
    }));
  }

  const response = ResponseSchema.safeParse(raw).data;
  const words = response?.words ?? [];
  if (!response || (words.length === 0 && response.transcript.trim() !== "")) {
    throw new SttError("invalid_response");
  }
  return {
    model: MODEL,
    mode,
    providerRequestId: batchId ?? response.request_id ?? null,
    raw,
    words: words.map((word) => ({
      text: word.text,
      ...toTimes(word.start, word.end, durationMs),
      confidence: null, // Sarvam reports none for words
      isFiller: isFiller(word.text),
    })),
  };
}
