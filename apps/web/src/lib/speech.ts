// Who can write down the speech of a new video.
import type { SpeechProvider, WebEnv } from "./env";

export interface SpeechChoice {
  id: SpeechProvider;
  name: string;
}

const NAMES: Record<SpeechProvider, string> = { deepgram: "Deepgram", sarvam: "Sarvam", whisper: "Whisper" };

/** The default comes first. Others only if the settings name them. */
export function listSpeech(env: Pick<WebEnv, "STT_PROVIDER" | "STT_PROVIDERS">): SpeechChoice[] {
  const first = env.STT_PROVIDER ?? "deepgram";
  return [first, ...(env.STT_PROVIDERS ?? []).filter((id) => id !== first)].map((id) => ({ id, name: NAMES[id] }));
}
