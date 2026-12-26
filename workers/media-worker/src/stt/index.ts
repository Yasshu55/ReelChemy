// The only way to transcribe. Nothing else may call a speech provider.
import { normalizeWords, TranscriptSchema, type Transcript } from "@reelchemy/edl";
import { deepgram } from "./deepgram.ts";
import { log, seconds } from "../log.ts";
import { SttError, type SttRequest } from "./provider.ts";
import { sarvam } from "./sarvam.ts";
import { whisper } from "./whisper.ts";
import type { WorkerEnv } from "../env.ts";

export { SttError } from "./provider.ts";
export { checkWhisper } from "./whisper.ts";

export type { Transcript };

const PROVIDERS = { deepgram, sarvam, whisper } as const;
type ProviderName = keyof typeof PROVIDERS;

/**
 * Transcribes once, then repairs the timing. The result is final: the same
 * answer always gives the same words and IDs.
 *
 * @returns store raw
 * privately and never send it to a browser
 */
export async function transcribe(
  env: WorkerEnv,
  provider: ProviderName,
  request: SttRequest,
  send: typeof fetch = fetch,
): Promise<{ transcript: Transcript; raw: unknown }> {
  if (request.signal.aborted) throw new SttError("aborted");
  const startedAt = Date.now();
  log("speech", `calling ${provider} with ${seconds(request.durationMs)} of sound`);
  const result = await PROVIDERS[provider](env, request, send).catch((error: unknown) => {
    log("speech", `${provider} failed after ${seconds(Date.now() - startedAt)}, ${error instanceof SttError ? error.code : "unknown problem"}`);
    throw error;
  });
  log("speech", `${provider} (${result.model}) answered in ${seconds(Date.now() - startedAt)}: ${result.words.length} words`);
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
