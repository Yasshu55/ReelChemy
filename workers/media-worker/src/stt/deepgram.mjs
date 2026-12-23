// Deepgram Nova-3, SPEC.md §7.2.
import { z } from "zod";
import { requestJson, SttError, toTimes } from "./provider.mjs";

const MODEL = "nova-3";
const TIMEOUT_MS = 120_000;
const QUERY = new URLSearchParams({
  model: MODEL,
  smart_format: "true",
  utterances: "true",
  filler_words: "true",
  punctuate: "true",
});

const time = z.number().nonnegative().nullish();
// Loose objects: only the fields used here are checked, and new ones are fine.
const ResponseSchema = z.object({
  metadata: z.object({ request_id: z.string().min(1).nullish() }),
  results: z.object({
    channels: z
      .array(
        z.object({
          alternatives: z
            .array(
              z.object({
                transcript: z.string(),
                words: z.array(
                  z.object({
                    word: z.string().trim().min(1),
                    punctuated_word: z.string().nullish(),
                    start: time,
                    end: time,
                    confidence: z.number().min(0).max(1).nullish(),
                  }),
                ),
              }),
            )
            .min(1),
        }),
      )
      .min(1),
  }),
});

/** Checked on the raw token, before punctuation is added for display. */
const FILLERS = new Set(["uh", "um"]);

/** @type {import("./provider.mjs").SttProvider} */
export async function deepgram(env, { wav, durationMs, mode, signal }, send) {
  if (!env.DEEPGRAM_API_KEY) throw new SttError("not_configured");
  if (mode !== "default") throw new SttError("unsupported_mode");

  const raw = await requestJson(
    send,
    `https://api.deepgram.com/v1/listen?${QUERY}`,
    {
      method: "POST",
      headers: {
        authorization: `Token ${env.DEEPGRAM_API_KEY}`,
        "content-type": "audio/wav",
      },
      body: wav,
      signal,
      timeoutMs: TIMEOUT_MS,
    },
  );
  const response = ResponseSchema.safeParse(raw).data;
  // Only the first channel's best alternative. "utterances" repeats the same
  // words and stays in the raw answer.
  const best = response?.results.channels[0]?.alternatives[0];
  if (!best || (best.words.length === 0 && best.transcript.trim() !== "")) {
    throw new SttError("invalid_response");
  }
  return {
    model: MODEL,
    mode,
    providerRequestId: response.metadata.request_id ?? null,
    raw,
    words: best.words.map((word) => ({
      text: word.punctuated_word?.trim() || word.word,
      ...toTimes(word.start, word.end, durationMs),
      confidence: word.confidence ?? null,
      isFiller: FILLERS.has(word.word.toLowerCase()),
    })),
  };
}
