// The two questions that need eyes: what is in a picture, and which clip fits.
// What is asked, and how the answers are checked, is in packages/editorial.
import { askToLook, askToPick, type ClipChoice, LOOK_SYSTEM, PICK_SYSTEM, readLook, readPicks, type Seen } from "@reelchemy/editorial";
import { askModel, type ModelRun } from "./run";
import type { LlmImage, LlmProvider } from "./types";

const TIMEOUT_MS = 60_000;
const MAX_OUTPUT_TOKENS = 1_500;

/** Null if the model cannot see, does not answer, or answers with something else. */
export async function lookAtPicture(llm: LlmProvider, run: ModelRun, image: LlmImage, note: string): Promise<Seen | null> {
  if (!llm.canSee) return null;
  const answer = await askModel(
    llm,
    run,
    { system: LOOK_SYSTEM, messages: [{ role: "user", content: askToLook(note), images: [image] }], maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS },
    (text) => {
      const seen = readLook(text);
      return { seen, isValid: seen !== null };
    },
  );
  return answer.ok ? answer.reading.seen : null;
}

/** The chosen option for each clip. Null for a clip means that none fits. */
export async function pickClips(
  llm: LlmProvider,
  run: ModelRun,
  clips: readonly ClipChoice[],
  stills: LlmImage[],
): Promise<(number | null)[] | null> {
  if (!llm.canSee) return null;
  const answer = await askModel(
    llm,
    run,
    { system: PICK_SYSTEM, messages: [{ role: "user", content: askToPick(clips), images: stills }], maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: TIMEOUT_MS },
    (text) => {
      const picks = readPicks(text, clips);
      return { picks, isValid: picks !== null };
    },
  );
  return answer.ok ? answer.reading.picks : null;
}
