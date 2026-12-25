// Asks a model to direct a whole edit. What it may suggest, and how that is
// checked, is in packages/editorial. This file only holds the conversation.
import {
  askForAnotherIdea,
  askForCorrections,
  askForLess,
  askForPlan,
  askForRepair,
  describeVideo,
  divideVideo,
  estimateTokens,
  type Group,
  joinParts,
  partWith,
  type Plan,
  type PlanContext,
  type PlanReading,
  readCorrections,
  readPlan,
  sceneOf,
  stylePart,
  SYSTEM,
  withNames,
} from "@reelchemy/editorial";
import { askModel, joinRuns, type ModelRun, newRun } from "./run";
import type { LlmErrorCode, LlmMessage, LlmProvider } from "./types";

const MAX_INPUT_TOKENS = 24_000;
const MAX_OUTPUT_TOKENS = 8_000;
/** For the first answer and its repair together. */
const PLAN_TIME_MS = 180_000;
/** For all parts of a long video. */
const PARTS_TIME_MS = 330_000;
/** The local AI tool answers four at most, and other people may be waiting. */
const PARTS_AT_ONCE = 3;
/** Failures that may be gone a moment later. */
const PASSING: readonly PlanFailureCode[] = ["llm_timeout", "llm_limited", "llm_unavailable", "llm_bad_answer", "llm_truncated"];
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
  endsAt = Date.now() + PLAN_TIME_MS,
): Promise<{ run: ModelRun } & ({ ok: true; reading: PlanReading } | { ok: false; code: PlanFailureCode })> {
  const run = newRun();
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

/** The longest that requestPlan may take for this video. */
export const planTime = (context: PlanContext) => (divideVideo(context).length > 1 ? PARTS_TIME_MS : PLAN_TIME_MS);

/** Plans the video, or one part of it. */
function planPart(llm: LlmProvider, context: PlanContext, wish: string | null, endsAt?: number) {
  const { edl, analysis, images, place, guide } = context;
  const question = askForPlan(describeVideo(edl, analysis, images), wish, context.newClipId !== undefined, place, stylePart(edl.style, guide));
  return converse(llm, question, (text) => readPlan(text, context), (text, first) => readCorrections(text, context, first), endsAt);
}

/**
 * Plans every part of a long video, a few at a time. A part that fails is tried
 * once more. If that fails too, its minute keeps its captions and the rest of
 * the plan is still used.
 */
async function planParts(llm: LlmProvider, context: PlanContext, parts: readonly PlanContext[], wish: string | null): ReturnType<typeof converse> {
  const endsAt = Date.now() + PARTS_TIME_MS;
  const results: Awaited<ReturnType<typeof planPart>>[] = [];
  const runs: ModelRun[] = [];
  const queue = parts.map((part, index) => ({ part, index, isRetry: false }));
  const work = async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { part, index, isRetry } = next;
      if (endsAt - Date.now() < MIN_REPAIR_MS) break;
      const result = await planPart(llm, part, wish, Math.min(endsAt, Date.now() + PLAN_TIME_MS));
      results[index] = result;
      runs.push(result.run);
      if (!result.ok && !isRetry && PASSING.includes(result.code)) queue.push({ part, index, isRetry: true });
    }
  };
  await Promise.all(Array.from({ length: PARTS_AT_ONCE }, work));
  const run = joinRuns(runs);
  const readings = results.flatMap((result) => (result?.ok ? [result.reading] : []));
  const failures = parts.flatMap((_, index) => {
    const result = results[index];
    if (result === undefined) return ["llm_timeout" as const];
    return result.ok || result.code === "no_ideas" ? [] : [result.code];
  });
  if (failures.length > 0) console.warn(`AI plan: ${failures.length} of ${parts.length} parts failed (${failures.join(", ")})`);
  if (readings.length === 0) return { ok: false, code: failures[0] ?? "no_ideas", run };
  const reading = joinParts(context, readings);
  return reading.groups.length > 0 ? { ok: true, reading, run } : { ok: false, code: "no_ideas", run };
}

/** Suggests the whole edit. Saves nothing. */
export async function requestPlan(
  llm: LlmProvider,
  context: PlanContext,
  wish: string | null,
): Promise<PlanResult<Plan>> {
  const parts = divideVideo(context);
  const result = await (parts.length > 1 ? planParts(llm, context, parts, wish) : planPart(llm, context, wish));
  if (!result.ok) return result;
  const { summary, groups, footage, dropped } = result.reading;
  return { ok: true, run: result.run, value: { summary: summary ?? "", groups, dropped, ...(footage.length > 0 ? { footage } : {}) } };
}

/** Suggests another scene in place of one. The other ideas do not change. */
export async function requestAnotherIdea(
  llm: LlmProvider,
  whole: PlanContext,
  plan: Plan,
  group: Group,
  wish: string | null,
): Promise<PlanResult<Group>> {
  // The rest of a long video would not fit, and does not matter here.
  const context = partWith(divideVideo(whole), sceneOf(group)?.firstWordId);
  const { edl, analysis, images, guide } = context;
  const isNear = (one: Group) => {
    const scene = sceneOf(one);
    const ids = scene ? [scene.firstWordId] : one.operations.flatMap((operation) => ("wordIds" in operation ? operation.wordIds : []));
    return ids.length === 0 || ids.every((id) => edl.words.some((word) => word.id === id));
  };
  const near = plan.groups.filter(isNear);
  const shown = near.map(({ id, kind, reason, operations }) => ({ id, kind, reason, operations }));
  const question = askForAnotherIdea(describeVideo(edl, analysis, images), withNames(shown, images), group.id, wish, stylePart(edl.style, guide));
  const others = near.filter(({ id }) => id !== group.id);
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
