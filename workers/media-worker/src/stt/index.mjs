// The only way to transcribe. Nothing else may call a speech provider.
import { normalizeWords, TranscriptSchema } from "@reelchemy/edl";
import { deepgram } from "./deepgram.mjs";
import { SttError } from "./provider.mjs";
import { sarvam } from "./sarvam.mjs";

export { SttError } from "./provider.mjs";

/** @typedef {import("@reelchemy/edl").Transcript} Transcript */

const PROVIDERS = /** @type {const} */ ({ deepgram, sarvam });
/** @typedef {keyof typeof PROVIDERS} ProviderName */

/**
 * Transcribes once, then repairs the timing. The result is final: the same
 * answer always gives the same words and IDs.
 *
 * @param {import("../env.mjs").WorkerEnv} env
 * @param {ProviderName} provider
 * @param {import("./provider.mjs").SttRequest} request
 * @param {typeof fetch} [send]
 * @returns {Promise<{ transcript: Transcript, raw: unknown }>} store raw
 *   privately and never send it to a browser
 */
export async function transcribe(env, provider, request, send = fetch) {
  if (request.signal.aborted) throw new SttError("aborted");
  const result = await PROVIDERS[provider](env, request, send);
  const normalized = normalizeWords(result.words, request.durationMs);
  if (!normalized.ok) throw new SttError("bad_timing");
  const transcript = TranscriptSchema.parse({
    provider,
    model: result.model,
    mode: result.mode,
    providerRequestId: result.providerRequestId,
    words: normalized.words,
  });
  return { transcript, raw: result.raw };
}
