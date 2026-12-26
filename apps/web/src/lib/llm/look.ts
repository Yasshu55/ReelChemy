// The questions that need eyes: what is in a picture, which clip fits, and
// whether the finished edit has a fault.
// What is asked, and how the answers are checked, is in packages/editorial.
import {
  askToCheck, askToLook, askToPick, CHECK_SYSTEM, type ClipChoice, type Fault, LOOK_SYSTEM, PICK_SYSTEM, type PlanImage, readFaults, readLook, readPicks, type Seen, type Still, stylePart,
} from "@reelchemy/editorial";
import type { EdlV1 } from "@reelchemy/edl";
import { CALLS } from "./limits";
import { askModel, type ModelRun } from "./run";
import type { LlmImage, LlmProvider } from "./types";

/** With more in one question, models overlook faults. */
const STILLS_AT_ONCE = 12;

/** Null if the model cannot see, does not answer, or answers with something else. */
export async function lookAtPicture(llm: LlmProvider, run: ModelRun, image: LlmImage, note: string): Promise<Seen | null> {
  if (!llm.canSee) return null;
  const answer = await askModel(
    llm,
    run,
    { step: "picture", ...CALLS.picture, system: LOOK_SYSTEM, messages: [{ role: "user", content: askToLook(note), images: [image] }] },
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
    { step: "clips", ...CALLS.clips, system: PICK_SYSTEM, messages: [{ role: "user", content: askToPick(clips), images: stills }] },
    (text) => {
      const picks = readPicks(text, clips);
      return { picks, isValid: picks !== null };
    },
  );
  return answer.ok ? answer.reading.picks : null;
}

/** The faults in stills of a finished edit. Null if nobody could look at any. */
export async function findFaults(
  llm: LlmProvider,
  run: ModelRun,
  { stills, pictures, edl, images, guide }: { stills: readonly Still[]; pictures: readonly LlmImage[]; edl: EdlV1; images: readonly PlanImage[]; guide: string | undefined },
): Promise<Fault[] | null> {
  const style = stylePart(edl.style, guide);
  const parts = Array.from({ length: Math.ceil(stills.length / STILLS_AT_ONCE) }, (_, index) => index * STILLS_AT_ONCE);
  const answers = await Promise.all(
    parts.map(async (from) => {
      const own = stills.slice(from, from + STILLS_AT_ONCE);
      const answer = await askModel(
        llm,
        run,
        {
          step: "check",
          ...CALLS.check,
          system: CHECK_SYSTEM,
          style,
          messages: [{ role: "user", content: askToCheck(own, edl, images), images: pictures.slice(from, from + STILLS_AT_ONCE) }],
        },
        (text) => {
          const faults = readFaults(text, own);
          return { faults, isValid: faults !== null };
        },
      );
      return answer.ok ? answer.reading.faults : null;
    }),
  );
  return answers.every((faults) => faults === null) ? null : answers.flatMap((faults) => faults ?? []);
}
