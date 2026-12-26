// The last look at an edit before it is saved (SPEC.md §7.8). A model sees
// stills of the real thing and names faults. What is faulty gets another idea,
// or the speaker alone. After that the new scenes are looked at once more.
import { applyGroups, chooseStills, type Fault, firstChoice, type Group, groupAt, keepClips, MILD_FAULTS, type Plan, type PlanContext, sceneOf, type Still } from "@reelchemy/editorial";
import { applyPatch, type EdlPatchResponse, type EdlV1 } from "@reelchemy/edl";
import type { ClipSearch } from "./footage";
import type { LlmProvider } from "./llm";
import type { LlmImage } from "./llm/types";
import { requestAnotherIdea } from "./llm/director";
import { CHECK_TIME_MS, MIN_REPAIR_MS, SECOND_LOOK_MS } from "./llm/limits";
import { findFaults } from "./llm/look";
import { addCalls, type ModelRun } from "./llm/run";
import { count, log } from "./log";

/** Other ideas cost a call each. Beyond this the speaker is shown. */
const MAX_FIXES = 6;
const FIXES_AT_ONCE = 3;
/** How far a caption moves away from a face, in percent of the height. */
const CAPTION_STEP = 12;

/** What the user is told about the look. */
export interface EditChecks {
  /** Null if somebody looked. Otherwise why not. */
  skipped: "no_eyes" | "no_stills" | "no_answer" | null;
  stills: number;
  /** Faults that were found, and those that are gone. */
  found: number;
  fixed: number;
  /** What the library had for each clip, and what the model chose. Older runs and those without clips have none. */
  clips?: ClipSearch[];
}

export interface Settled {
  accepted: string[];
  patch: EdlPatchResponse;
  edl: EdlV1;
}

/** The ideas that work together, without the doubtful ones. */
export function settle(context: PlanContext, plan: Plan): Settled | null {
  // Scenes whose only clip is missing fail here, because the clip is unknown.
  let groups = plan.groups.map((group) => keepClips(group, (assetId) => context.images.some(({ id }) => id === assetId)));
  for (;;) {
    const accepted = firstChoice(groups);
    if (accepted.size === 0) return null;
    const { patch, result } = applyGroups(context, { summary: plan.summary, groups, ...(plan.graphics ? { graphics: plan.graphics } : {}) }, accepted);
    if (result.ok) return { patch, edl: result.edl, accepted: [...accepted] };
    const faulty = groupAt(groups, result.error.operationIndex);
    if (!faulty) return null;
    groups = groups.filter((group) => group !== faulty);
  }
}

const isMild = ({ kind }: Fault) => MILD_FAULTS.includes(kind);
const replace = (plan: Plan, id: string, group: Group): Plan => ({ ...plan, groups: plan.groups.map((one) => (one.id === id ? group : one)) });
/** Doubtful ideas are not shown, but the user still sees them in the plan. */
const leaveOut = (plan: Plan, group: Group): Plan => replace(plan, group.id, { ...group, uncertain: true });

export interface Look {
  /** Stills of the reference of the style. None if it has none. */
  references?: readonly LlmImage[];
  draw: (edl: EdlV1, frames: readonly number[], endsAt: number) => Promise<LlmImage[] | null>;
}

/** Looks at a settled edit, and repairs what is wrong with it. Never fails. */
export async function checkEdit(
  llm: LlmProvider,
  run: ModelRun,
  context: PlanContext,
  { plan, settled }: { plan: Plan; settled: Settled },
  { draw, references = [] }: Look,
): Promise<{ plan: Plan; settled: Settled | null; checks: EditChecks }> {
  const endsAt = Date.now() + CHECK_TIME_MS;
  const unseen = (skipped: EditChecks["skipped"], stills = 0) => ({ plan, settled, checks: { skipped, stills, found: 0, fixed: 0 } });
  if (!llm.canSee) return unseen("no_eyes");

  const look = async (edl: EdlV1, stills: readonly Still[]): Promise<Fault[] | "no_stills" | "no_answer"> => {
    const pictures = await draw(edl, stills.map(({ frame }) => frame), endsAt);
    if (!pictures) return "no_stills";
    return (await findFaults(llm, run, { stills, pictures, references, edl, images: context.images, graphics: plan.graphics, guide: context.guide })) ?? "no_answer";
  };

  const stills = chooseStills(settled.edl);
  if (stills.length === 0) return unseen(null);
  const faults = await look(settled.edl, stills);
  if (typeof faults === "string") return unseen(faults);
  log("edit", faults.length === 0 ? "the look found nothing wrong" : `the look found ${count(faults.length, "fault")}: ${faults.map(({ kind }) => kind).join(", ")}`);
  if (faults.length === 0) return unseen(null, stills.length);

  const groupOf = (from: Plan, { still }: Fault) => from.groups.find((group) => sceneOf(group)?.firstWordId === still.firstWordId && settled.accepted.includes(group.id));
  const checks: EditChecks = { skipped: null, stills: stills.length, found: faults.length, fixed: 0 };
  let next = plan;
  /** The scenes that got another idea, with the fault of the one before. */
  const changed = new Map<string, Fault>();
  const queue = faults.flatMap((fault) => {
    const group = fault.still.firstWordId === null ? undefined : groupOf(plan, fault);
    return group ? [{ fault, group }] : [];
  });
  // The worst first, in case there is not enough time for all.
  queue.sort((a, b) => Number(isMild(a.fault)) - Number(isMild(b.fault)));
  for (const { fault, group } of queue.splice(MAX_FIXES)) {
    if (isMild(fault)) continue;
    next = leaveOut(next, group);
    checks.fixed += 1;
  }
  const work = async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const { fault, group } = one;
      const until = endsAt - SECOND_LOOK_MS;
      const wish = `Somebody looked at the finished video, and this is wrong with the scene: ${fault.what} Show the same thought in another way, so that this cannot happen again.`;
      const result = until - Date.now() < MIN_REPAIR_MS ? null : await requestAnotherIdea(llm, context, next, group, wish, { step: "fix", endsAt: until });
      if (result) addCalls(run, result.run);
      const better = result?.ok ? { ...result.value, uncertain: false } : null;
      const tried = better && settle(context, replace(next, group.id, better));
      if (better && tried?.accepted.includes(group.id)) {
        next = replace(next, group.id, better);
        changed.set(sceneOf(better)!.firstWordId, fault);
      } else if (!isMild(fault)) {
        next = leaveOut(next, group);
        checks.fixed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: FIXES_AT_ONCE }, work));

  // A caption on a face moves for the whole video, to where most stills want it.
  const wanted = faults.reduce((sum, { caption }) => sum + (caption === "up" ? -1 : caption === "down" ? 1 : 0), 0);
  const { positionY } = settled.edl.captionStyle;
  const step = (from: number) => Math.min(85, Math.max(15, from + Math.sign(wanted) * CAPTION_STEP));
  let moved = step(positionY);
  // Scenes get another idea anyway. These are the stills of the speaker alone.
  const onFaces = moved === positionY ? [] : faults.filter(({ caption, still }) => still.firstWordId === null && caption === (wanted < 0 ? "up" : "down"));
  const finish = (from: Plan): Settled | null => {
    const result = settle(context, from);
    if (!result || moved === positionY) return result;
    const operation = { op: "update_caption_style" as const, patch: { positionY: moved } };
    const applied = applyPatch(result.edl, { summary: from.summary, operations: [operation] }, context.analysis, context.proposalId);
    return applied.ok ? { ...result, edl: applied.edl, patch: { ...result.patch, operations: [...result.patch.operations, operation] } } : result;
  };

  let last = finish(next);
  if (last && changed.size + onFaces.length > 0) {
    const again = [...(changed.size > 0 ? chooseStills(last.edl, new Set(changed.keys())) : []), ...onFaces.map(({ still }) => still)];
    const left = again.length === 0 ? [] : await look(last.edl, again);
    const remaining = typeof left === "string" ? [] : left;
    const captionsOf = (found: readonly Fault[]) => onFaces.filter(({ still }) => found.some((fault) => fault.caption !== null && fault.still.frame === still.frame));
    const inTheWay = captionsOf(remaining);
    checks.fixed += typeof left === "string" ? 0 : onFaces.length - inTheWay.length;
    const bad = new Set(remaining.filter((fault) => !isMild(fault)).map((fault) => fault.still.firstWordId));
    for (const [firstWordId, fault] of changed) {
      const group = next.groups.find((one) => sceneOf(one)?.firstWordId === firstWordId);
      // Nobody saw the new idea, and the one before was really wrong.
      const isUnknown = typeof left === "string" && !isMild(fault);
      if (group && (bad.has(firstWordId) || isUnknown)) next = leaveOut(next, group);
      checks.fixed += 1;
    }
    // A caption that is still on a face moves once more.
    const isMoving = inTheWay.length > 0 && step(moved) !== moved;
    if (isMoving) moved = step(moved);
    last = finish(next);
    if (last && isMoving) {
      const end = await look(last.edl, inTheWay.map(({ still }) => still));
      if (typeof end !== "string") checks.fixed += inTheWay.length - captionsOf(end).length;
    }
  }
  log("edit", `${checks.fixed} of them solved, by another idea or by leaving the scene out`);
  return { plan: next, settled: last, checks };
}
