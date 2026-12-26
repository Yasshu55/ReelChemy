// Asks a model that can see for the style of a reference video, with one
// repair. What is asked and how the answer is checked is in packages/editorial.
import { askForBetterStyle, askForStyle, type ReferenceStyle, readReferenceStyle, type ShownFrame, STYLE_SYSTEM, type StyleReading } from "@reelchemy/editorial";
import type { ReferenceMeasures, Style } from "@reelchemy/edl";
import { CALLS } from "./limits";
import { askModel, type ModelRun, newRun } from "./run";
import type { LlmErrorCode, LlmImage, LlmMessage, LlmProvider } from "./types";

export type StyleResult = { run: ModelRun } & ({ ok: true; value: ReferenceStyle } | { ok: false; code: LlmErrorCode | "style_unusable" });

export async function requestStyle(
  llm: LlmProvider,
  { rowId, frames, pictures, measures }: { rowId: string; frames: readonly ShownFrame[]; pictures: LlmImage[]; measures: ReferenceMeasures },
  findProblems: (style: Style) => string[],
): Promise<StyleResult> {
  const run = newRun();
  const question = askForStyle(frames, measures);
  const messages: LlmMessage[] = [{ role: "user", content: question, images: pictures }];
  let given = "";
  const ask = () =>
    askModel(llm, run, { step: "style", ...CALLS.style, system: STYLE_SYSTEM, messages }, (text) => {
      given = text;
      const reading: StyleReading = readReferenceStyle(text, rowId, frames, measures, findProblems);
      return { reading, isValid: reading.ok };
    });

  let answer = await ask();
  if (answer.ok && !answer.reading.reading.ok) {
    run.repairs = 1;
    // A color can be put right without the pictures, which would cost the same again.
    messages[0] = { role: "user", content: question };
    messages.push({ role: "assistant", content: given }, { role: "user", content: askForBetterStyle(answer.reading.reading.problems) });
    answer = await ask();
  }
  if (!answer.ok) return { ok: false, code: answer.code, run };
  const { reading } = answer.reading;
  return reading.ok ? { ok: true, value: reading.value, run } : { ok: false, code: "style_unusable", run };
}
