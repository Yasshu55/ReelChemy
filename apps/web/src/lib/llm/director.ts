// Asks a model to direct a whole edit. What it may suggest, and how that is
// checked, is in packages/editorial. This file only holds the conversation.
import {
  askForAnotherIdea,
  askForCorrections,
  askForLess,
  askForPlan,
  askForRepair,
  describeVideo,
  estimateTokens,
  type Group,
  type Plan,
  type PlanContext,
  type PlanReading,
  readCorrections,
  readPlan,
  sceneOf,
  SYSTEM,
  withNames,
} from "@reelchemy/editorial";
import { askModel, type ModelRun, newRun } from "./run";
import type { LlmErrorCode, LlmMessage, LlmProvider } from "./types";

const MAX_INPUT_TOKENS = 24_000;
const MAX_OUTPUT_TOKENS = 8_000;
/** For the first answer and its repair together. */
export const PLAN_TIME_MS = 120_000;
/** A repair needs about as long as the answer it repairs. */
const MIN_REPAIR_MS = 20_000;

export type PlanFailureCode =
  | LlmErrorCode
  /** The model thinks that the video is good as it is. */
  | "no_ideas"
  /** More words than one request can hold. */
  | "plan_too_long";

export type PlanResult<T> = { run: ModelRun } & ({ ok: true; value: T } | { ok: false; code: PlanFailureCode });

/**
 * One question and at most one repair. Every idea that works is kept, even if
 * the repair does not come or is worse. An answer that was cut off is never
 * used, but its repair may ask for a shorter one.
 * With `correct`, a repair asks only for the ideas that were refused.
 */
async function converse(
  llm: LlmProvider,
  question: string,
  read: (text: string) => PlanReading,
  correct?: (text: string, first: PlanReading) => PlanReading,
): Promise<{ run: ModelRun } & ({ ok: true; reading: PlanReading } | { ok: false; code: PlanFailureCode })> {
  const run = newRun();
  const endsAt = Date.now() + PLAN_TIME_MS;
  const messages: LlmMessage[] = [{ role: "user", content: question }];
  const size = () => estimateTokens(SYSTEM + messages.map(({ content }) => content).join(""));
  if (size() > MAX_INPUT_TOKENS) return { ok: false, code: "plan_too_long", run };

  const ask = async (readAnswer: typeof read) => {
    let text = "";
    const answer = await askModel(
      llm,
      run,
      { system: SYSTEM, messages: [...messages], maxOutputTokens: MAX_OUTPUT_TOKENS, timeoutMs: endsAt - Date.now() },
      (answered) => {
        const reading = readAnswer((text = answered));
        return { ...reading, isValid: reading.problems.length === 0 };
      },
    );
    return { answer, text };
  };

  const hasTime = () => endsAt - Date.now() >= MIN_REPAIR_MS;
  let { answer: first, text } = await ask(read);
  if (!first.ok && first.code === "llm_truncated" && hasTime()) {
    run.repairs = 1;
    run.schemaValidFirstPass = false;
    messages[0] = { role: "user", content: askForLess(question) };
    ({ answer: first, text } = await ask(read));
  }
  if (!first.ok) return { ok: false, code: first.code, run };
  let best = first.reading;
  if (best.problems.length > 0 && run.repairs === 0) {
    const isPartly = correct !== undefined && best.summary !== null;
    const reading = best;
    const problems = best.problems.join("\n").slice(0, 2_000);
    messages.push(
      { role: "assistant", content: text },
      { role: "user", content: isPartly ? askForCorrections(problems) : askForRepair(problems) },
    );
    if (hasTime() && size() <= MAX_INPUT_TOKENS) {
      run.repairs = 1;
      const { answer: second } = await ask(isPartly ? (answer) => correct(answer, reading) : read);
      if (second.ok && second.reading.groups.length >= best.groups.length) best = second.reading;
    }
  }
  if (best.groups.length > 0) return { ok: true, reading: best, run };
  return { ok: false, code: best.problems.length > 0 ? "llm_bad_answer" : "no_ideas", run };
}

/** Suggests the whole edit. Saves nothing. */
export async function requestPlan(
  llm: LlmProvider,
  context: PlanContext,
  wish: string | null,
): Promise<PlanResult<Plan>> {
  const { edl, analysis, images } = context;
  const question = askForPlan(describeVideo(edl, analysis, images), wish, context.newClipId !== undefined);
  const result = await converse(llm, question, (text) => readPlan(text, context), (text, first) => readCorrections(text, context, first));
  if (!result.ok) return result;
  const { summary, groups, footage, dropped } = result.reading;
  return { ok: true, run: result.run, value: { summary: summary ?? "", groups, dropped, ...(footage.length > 0 ? { footage } : {}) } };
}

/** Suggests another scene in place of one. The other ideas do not change. */
export async function requestAnotherIdea(
  llm: LlmProvider,
  context: PlanContext,
  plan: Plan,
  group: Group,
  wish: string | null,
): Promise<PlanResult<Group>> {
  const { edl, analysis, images } = context;
  const shown = plan.groups.map(({ id, kind, reason, operations }) => ({ id, kind, reason, operations }));
  const question = askForAnotherIdea(describeVideo(edl, analysis, images), withNames(shown, images), group.id, wish);
  const others = plan.groups.filter(({ id }) => id !== group.id);
  const result = await converse(llm, question, (text) => {
    const reading = readPlan(text, context, others);
    const isOneScene = reading.groups.length === 1 && sceneOf(reading.groups[0]!) !== undefined;
    if (reading.problems.length > 0 || isOneScene) return reading;
    return { ...reading, groups: [], problems: ["Answer with exactly one group of kind \"scene\" that adds one scene."] };
  });
  if (!result.ok) return result;
  const found = result.reading.groups.find((one) => sceneOf(one));
  if (!found) return { ok: false, code: "llm_bad_answer", run: result.run };
  // It takes the place of the old one, with the same ties to the others.
  const { returnsTo = null } = sceneOf(group) ?? {};
  const operations = found.operations.map((operation) =>
    operation.op === "add_scene" ? { ...operation, scene: { ...operation.scene, returnsTo } } : operation,
  );
  return { ok: true, run: result.run, value: { ...found, id: group.id, needs: group.needs, operations } };
}
