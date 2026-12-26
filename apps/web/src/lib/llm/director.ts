// Asks a model to direct a whole edit. What it may suggest, and how that is
// checked, is in packages/editorial. This file only holds the conversation.
import {
  applyGroups,
  askForAnotherIdea,
  askForBetter,
  askForCorrections,
  askForCriticism,
  askForLess,
  askForPlan,
  askForRepair,
  askForScene,
  askForStory,
  askWithShots,
  CRITIC_SYSTEM,
  type Critique,
  describeCamera,
  describePlan,
  describeVideo,
  divideVideo,
  estimateTokens,
  firstChoice,
  type Group,
  joinParts,
  type Keyframe,
  MAX_PART_SHOTS,
  MAX_STORY_SHOTS,
  partWith,
  type Plan,
  type PlanContext,
  type PlanReading,
  readBetter,
  readCorrections,
  readCriticism,
  readPlan,
  readStory,
  sceneOf,
  SHOTS_SEEN,
  shotsOf,
  spreadOut,
  type Storyboard,
  STORY_SYSTEM,
  storyPart,
  stylePart,
  SYSTEM,
  withNames,
  withoutWeak,
} from "@reelchemy/editorial";
import type { EdlOperation, Scene } from "@reelchemy/edl";
import { CALLS, type CallStep, IMPROVE_TIME_MS, MIN_REPAIR_MS, PARTS_TIME_MS, talkTime } from "./limits";
import { addCalls, askModel, joinRuns, type ModelRun, newRun } from "./run";
import type { LlmErrorCode, LlmImage, LlmMessage, LlmProvider } from "./types";

const MAX_INPUT_TOKENS = 24_000;
/** The local AI tool answers four at most, and other people may be waiting. */
const PARTS_AT_ONCE = 3;
/**
 * How long the first part of a long video is alone at most. The cache can be
 * read as soon as the first answer begins, and it lasts only 5 minutes, so
 * waiting for the end of a long answer could be too late.
 */
const HEAD_START_MS = 60_000;
/** Failures that may be gone a moment later. */
const PASSING: readonly PlanFailureCode[] = ["llm_timeout", "llm_limited", "llm_unavailable", "llm_bad_answer", "llm_truncated"];

export type PlanFailureCode =
  | LlmErrorCode
  /** The model thinks that the video is good as it is. */
  | "no_ideas"
  /** More words than one request can hold. */
  | "plan_too_long";

export type PlanResult<T> = { run: ModelRun } & ({ ok: true; value: T } | { ok: false; code: PlanFailureCode });

/** A still of one shot of the raw footage. */
export interface ShotPicture {
  shot: Keyframe;
  image: LlmImage;
}
/** The pictures of a question, and what is said about them. */
interface Shown {
  text: string;
  images: LlmImage[];
}

/** The stills of these words, at most this many. */
function showShots({ edl }: Pick<PlanContext, "edl">, shots: readonly ShotPicture[], most: number): Shown {
  const own = new Set(spreadOut(shotsOf(edl, shots.map(({ shot }) => shot)), most));
  const chosen = shots.filter(({ shot }) => own.has(shot));
  return { text: askWithShots(chosen.map(({ shot }) => shot), edl), images: chosen.map(({ image }) => image) };
}
const withPictures = (content: string, { text, images }: Shown): LlmMessage => ({ role: "user", content: content + text, ...(images.length > 0 ? { images } : {}) });

/**
 * One question and at most one repair. Every idea that works is kept, even if
 * the repair does not come or is worse. An answer that was cut off is never
 * used, but its repair may ask for a shorter one.
 * With `correct`, a repair asks only for the ideas that were refused.
 * A repair does not send the pictures again, unless the first answer was lost.
 */
async function converse(
  llm: LlmProvider,
  step: CallStep,
  style: string,
  question: string,
  read: (text: string) => PlanReading,
  correct?: (text: string, first: PlanReading) => PlanReading,
  endsAt = Infinity,
  shown: Shown = { text: "", images: [] },
): Promise<{ run: ModelRun } & ({ ok: true; reading: PlanReading } | { ok: false; code: PlanFailureCode })> {
  const run = newRun();
  const until = Math.min(endsAt, Date.now() + talkTime(step));
  const { maxOutputTokens, timeoutMs } = CALLS[step];
  const messages: LlmMessage[] = [withPictures(question, shown)];
  const size = () => estimateTokens(SYSTEM + style + messages.map(({ content }) => content).join(""));
  if (size() > MAX_INPUT_TOKENS) return { ok: false, code: "plan_too_long", run };

  const ask = async (readAnswer: typeof read) => {
    let text = "";
    const answer = await askModel(
      llm,
      run,
      { step, system: SYSTEM, style, messages: [...messages], maxOutputTokens, timeoutMs: Math.max(1, Math.min(timeoutMs, until - Date.now())) },
      (answered) => {
        const reading = readAnswer((text = answered));
        return { ...reading, isValid: reading.problems.length === 0, ...(reading.summary === null ? {} : { complaints: reading.problems }) };
      },
    );
    return { answer, text };
  };

  const hasTime = () => until - Date.now() >= MIN_REPAIR_MS;
  let { answer: first, text } = await ask(read);
  if (!first.ok && first.code === "llm_truncated" && hasTime()) {
    run.repairs = 1;
    run.schemaValidFirstPass = false;
    messages[0] = withPictures(askForLess(question), shown);
    ({ answer: first, text } = await ask(read));
  }
  if (!first.ok) return { ok: false, code: first.code, run };
  let best = first.reading;
  if (best.problems.length > 0 && run.repairs === 0) {
    const isPartly = correct !== undefined && best.summary !== null;
    const reading = best;
    const problems = best.problems.join("\n").slice(0, 2_000);
    if (shown.images.length > 0) messages[0] = { role: "user", content: question + SHOTS_SEEN };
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

/** The second part of the system prompt. The parts of a long video share it. */
const styleOf = ({ edl, guide }: Pick<PlanContext, "edl" | "guide">) => stylePart(edl.style, guide);

/** The longest that requestPlan may take for this video. */
export const planTime = (context: PlanContext, thinks = false) =>
  divideVideo(context).length > 1 ? PARTS_TIME_MS + (thinks ? 2 * IMPROVE_TIME_MS : 0) : talkTime("plan") + (thinks ? IMPROVE_TIME_MS : 0);

/**
 * Reads the whole speech before anything is planned, so that every part of a
 * long video knows the story. Null if that did not work, and then the plan is
 * made without it.
 */
export async function requestStory(llm: LlmProvider, context: PlanContext, wish: string | null, shots: readonly ShotPicture[] = []): Promise<{ run: ModelRun; story: Storyboard | null }> {
  const run = newRun();
  const { edl, analysis, images } = context;
  const style = styleOf(context);
  const { scenes: _, ...video } = describeVideo(edl, analysis, images);
  const message = withPictures(askForStory(video, describeCamera(edl), wish), showShots(context, shots, MAX_STORY_SHOTS));
  if (estimateTokens(STORY_SYSTEM + style + message.content) > MAX_INPUT_TOKENS) return { run, story: null };
  const answer = await askModel(
    llm,
    run,
    { step: "storyboard", ...CALLS.storyboard, system: STORY_SYSTEM, style, messages: [message] },
    (text) => {
      const story = readStory(text, edl);
      return { story, isValid: story !== null };
    },
  );
  return { run, story: answer.ok ? answer.reading.story : null };
}

/** Lets a critic read a plan, and asks for better versions of what is weak. Never makes it worse. */
async function improve(llm: LlmProvider, context: PlanContext, wish: string | null, question: string, reading: PlanReading, run: ModelRun): Promise<PlanReading> {
  const { edl, images, story } = context;
  const style = styleOf(context);
  const { result } = applyGroups(context, { summary: "x", groups: reading.groups, footage: reading.footage, graphics: reading.graphics }, firstChoice(reading.groups));
  if (!result.ok) return reading;
  const side = newRun();
  const plan = describePlan(result.edl, reading.groups, images, reading.graphics);
  const criticism = await askModel(
    llm,
    side,
    { step: "critic", ...CALLS.critic, system: CRITIC_SYSTEM, style, messages: [{ role: "user", content: askForCriticism(plan, story, wish) }] },
    (text) => {
      const critique = readCriticism(text, result.edl, reading.groups);
      return { critique, isValid: critique !== null };
    },
  );
  const critique = criticism.ok ? criticism.reading.critique : null;
  let better = reading;
  if (critique && (critique.weak.some(({ remove }) => !remove) || critique.missing.length > 0)) {
    const wanted = { ...critique, weak: critique.weak.filter(({ remove }) => !remove) };
    const shown = { summary: reading.summary, groups: reading.groups.map(({ id: _, ...group }) => group) };
    const messages: LlmMessage[] = [
      { role: "user", content: question },
      { role: "assistant", content: JSON.stringify(withNames(shown, images, reading.graphics)) },
      { role: "user", content: askForBetter(named(wanted, reading.groups)) },
    ];
    if (estimateTokens(SYSTEM + style + messages.map(({ content }) => content).join("")) <= MAX_INPUT_TOKENS) {
      const answer = await askModel(
        llm,
        side,
        { step: "better", ...CALLS.better, system: SYSTEM, style, messages },
        (text) => ({ reading: readBetter(text, context, reading, wanted), isValid: true }),
      );
      if (answer.ok) better = answer.reading.reading;
    }
  }
  addCalls(run, side);
  return withoutWeak(context, better, critique?.weak.filter(({ remove }) => remove).map(({ id }) => id) ?? []);
}

/** The model sees its plan without IDs, so the critic's ideas are counted in that list. */
const named = (critique: Critique, groups: readonly Group[]): Critique => ({
  ...critique,
  weak: critique.weak
    .map((one) => ({ ...one, at: groups.findIndex(({ id }) => id === one.id) }))
    .sort((a, b) => Number(a.id.slice(1)) - Number(b.id.slice(1)))
    .map(({ at, ...one }) => ({ ...one, id: `g${at + 1}` })),
});

interface PlanOptions {
  /** Whether a critic reads the plan too. That takes about twice as long. */
  thinks?: boolean;
  /** Stills of the raw footage, for a model that can see. */
  shots?: readonly ShotPicture[];
}

/** Plans the video, or one part of it. `onPlanned` comes before the critic. */
async function planPart(llm: LlmProvider, context: PlanContext, wish: string | null, { thinks, shots }: Required<PlanOptions>, endsAt?: number, onPlanned?: () => void): ReturnType<typeof converse> {
  const { edl, analysis, images, place, story } = context;
  const question = askForPlan(describeVideo(edl, analysis, images), wish, context.newClipId !== undefined, place, storyPart(story, edl), context.newGraphicId !== undefined);
  const result = await converse(llm, "plan", styleOf(context), question, (text) => readPlan(text, context), (text, first) => readCorrections(text, context, first), endsAt, showShots(context, shots, MAX_PART_SHOTS));
  onPlanned?.();
  if (!thinks || !result.ok) return result;
  return { ...result, reading: await improve(llm, context, wish, question, result.reading, result.run) };
}

/**
 * Plans every part of a long video, a few at a time. A part that fails is tried
 * once more. If that fails too, its minute keeps its captions and the rest of
 * the plan is still used.
 * The first part starts alone. The others then find the system prompt in the
 * cache, which would be written again for each part if all began together.
 */
async function planParts(llm: LlmProvider, context: PlanContext, parts: readonly PlanContext[], wish: string | null, options: Required<PlanOptions>): ReturnType<typeof converse> {
  // The critic of the last part still comes after this.
  const endsAt = Date.now() + PARTS_TIME_MS + (options.thinks ? IMPROVE_TIME_MS : 0);
  const results: Awaited<ReturnType<typeof planPart>>[] = [];
  const runs: ModelRun[] = [];
  const queue = parts.map((part, index) => ({ part, index, isRetry: false }));
  let onPlanned = () => {};
  const isCached = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, HEAD_START_MS);
    onPlanned = () => {
      clearTimeout(timer);
      resolve();
    };
  });
  const work = async (_: unknown, worker: number) => {
    if (worker > 0) await isCached;
    for (let next = queue.shift(); next; next = queue.shift()) {
      const { part, index, isRetry } = next;
      if (endsAt - Date.now() < MIN_REPAIR_MS) break;
      const result = await planPart(llm, part, wish, options, endsAt, onPlanned);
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
  { thinks = false, shots = [] }: PlanOptions = {},
): Promise<PlanResult<Plan>> {
  const parts = divideVideo(context);
  const result = await (parts.length > 1 ? planParts(llm, context, parts, wish, { thinks, shots }) : planPart(llm, context, wish, { thinks, shots }));
  if (!result.ok) return result;
  const { summary, groups, footage, graphics, dropped } = result.reading;
  return { ok: true, run: result.run, value: { summary: summary ?? "", groups, dropped, ...(footage.length > 0 ? { footage } : {}), ...(graphics.length > 0 ? { graphics } : {}) } };
}

/** Suggests another scene in place of one. The other ideas do not change. */
export async function requestAnotherIdea(
  llm: LlmProvider,
  whole: PlanContext,
  plan: Plan,
  group: Group,
  wish: string | null,
  { step = "idea", endsAt }: { step?: "idea" | "fix"; endsAt?: number } = {},
): Promise<PlanResult<Group>> {
  // The rest of a long video would not fit, and does not matter here.
  const context = partWith(divideVideo(whole), sceneOf(group)?.firstWordId);
  const { edl, analysis, images } = context;
  const isNear = (one: Group) => {
    const scene = sceneOf(one);
    const ids = scene ? [scene.firstWordId] : one.operations.flatMap((operation) => ("wordIds" in operation ? operation.wordIds : []));
    return ids.length === 0 || ids.every((id) => edl.words.some((word) => word.id === id));
  };
  const near = plan.groups.filter(isNear);
  const shown = near.map(({ id, kind, reason, operations }) => ({ id, kind, reason, operations }));
  const question = askForAnotherIdea(describeVideo(edl, analysis, images), withNames(shown, images, plan.graphics), group.id, wish);
  const others = near.filter(({ id }) => id !== group.id);
  const result = await converse(llm, step, styleOf(context), question, (text) => {
    const reading = readPlan(text, context, others);
    const isOneScene = reading.groups.length === 1 && sceneOf(reading.groups[0]!) !== undefined;
    if (reading.problems.length > 0 || isOneScene) return reading;
    return { ...reading, groups: [], problems: ["Answer with exactly one group of kind \"scene\" that adds one scene."] };
  }, undefined, endsAt);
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

/**
 * Designs one scene for some words, as the user asks in the chat. A scene that
 * it replaces must be gone from the video already. Returns the operations.
 */
export async function requestScene(
  llm: LlmProvider,
  whole: PlanContext,
  { firstWordId, lastWordId, before, wish }: { firstWordId: string; lastWordId: string; before: Scene | null; wish: string },
  endsAt: number,
): Promise<PlanResult<EdlOperation[]>> {
  const context = partWith(divideVideo(whole), firstWordId);
  const { edl, analysis, images } = context;
  const position = new Map(edl.words.map(({ id }, index) => [id, index]));
  const [from, to] = [position.get(firstWordId) ?? 0, position.get(lastWordId) ?? edl.words.length - 1];
  const question = askForScene(describeVideo(edl, analysis, images), [firstWordId, lastWordId], before && withNames(before, images), wish);
  const isWanted = (group: Group) => {
    const start = position.get(sceneOf(group)?.firstWordId ?? "") ?? -1;
    return start >= from && start <= to;
  };
  const result = await converse(llm, "scene", styleOf(context), question, (text) => {
    const reading = readPlan(text, context);
    if (reading.problems.length > 0 || (reading.groups.length === 1 && isWanted(reading.groups[0]!))) return reading;
    return { ...reading, groups: [], problems: [`Answer with exactly one group of kind "scene" that adds one scene, whose first word is from ${firstWordId} to ${lastWordId}.`] };
  }, undefined, endsAt);
  if (!result.ok) return result;
  const found = result.reading.groups.find(isWanted);
  if (!found) return { ok: false, code: "llm_bad_answer", run: result.run };
  const operations = found.operations.map((operation): EdlOperation =>
    operation.op === "add_scene" ? { ...operation, scene: { ...operation.scene, returnsTo: before?.returnsTo ?? null } } : operation,
  );
  return { ok: true, run: result.run, value: operations };
}
