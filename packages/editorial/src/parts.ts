import { type EdlV1, endsSentence, FPS, MAX_GENERATED, placeWords } from "@reelchemy/edl";
import { applyGroups, shownOf, ORDER, type PlanContext, type PlanReading, repetition } from "./check.ts";
import { firstChoice, type Group, MAX_FOOTAGE, MAX_PLAN_GROUPS, MAX_REASON_LENGTH, MAX_VIDEO_FOOTAGE, sceneOf, settleGraphic, withNeeds } from "./plan.ts";

/*
 * A long video is planned in parts of about a minute (SPEC.md §6.7), so every
 * minute gets as much attention as a short video does. The parts are put
 * together and checked against the whole video.
 */

export interface PartPlace {
  /** From 0. */
  index: number;
  count: number;
  /** What is said in the other parts. */
  before: string;
  after: string;
  /** How many clips this part may ask for. */
  clips: number;
  /** How many graphics it may have drawn for it. */
  graphics: number;
}

const PART_SECONDS = 60;
/** Up to this length a video stays whole. */
const WHOLE_SECONDS = 80;
/** A break in the middle of a sentence counts as this many seconds too far away. */
const BROKEN_SENTENCE_SECONDS = 15;

/** The video itself, or its parts in order. They break where a sentence ends. */
export function divideVideo(context: PlanContext): PlanContext[] {
  const { edl, analysis } = context;
  const placed = placeWords(edl);
  const total = (placed.at(-1)?.endFrame ?? 0) / FPS;
  if (total <= WHOLE_SECONDS) return [context];

  const count = Math.ceil(total / PART_SECONDS);
  const position = new Map(edl.words.map(({ id }, index) => [id, index]));
  const at = (id: string) => position.get(id) ?? -1;
  // A scene that the video has already stays in one piece.
  const scenes = (edl.scenes ?? []).map(({ firstWordId, lastWordId }) => [at(firstWordId), at(lastWordId)] as const);
  /** The positions of the words that parts begin with. */
  const starts = [0];
  for (let index = 1; index < count; index += 1) {
    const wanted = (total * index) / count;
    let best: { start: number; cost: number } | undefined;
    for (const [i, { word, startFrame }] of placed.entries()) {
      const start = at(word.id);
      if (i === 0 || start <= starts.at(-1)! || scenes.some(([first, last]) => first < start && start <= last)) continue;
      const cost = Math.abs(startFrame / FPS - wanted) + (endsSentence(placed[i - 1]!.word.text) ? 0 : BROKEN_SENTENCE_SECONDS);
      if (!best || cost < best.cost) best = { start, cost };
    }
    if (best) starts.push(best.start);
  }

  const textOf = (words: EdlV1["words"]) => {
    const isHeard = new Set(placed.map(({ word }) => word.id));
    return words.filter(({ id }) => isHeard.has(id)).map(({ text }) => text).join(" ");
  };
  const clips = Math.min(MAX_FOOTAGE, Math.floor(MAX_VIDEO_FOOTAGE / starts.length));
  // Each part may ask for one at least. Beyond the limit of the video, joinParts takes what stands in.
  const graphics = Math.max(1, Math.floor(MAX_GENERATED / starts.length));
  return starts.map((start, index) => {
    const end = starts[index + 1] ?? edl.words.length;
    const words = edl.words.slice(start, end);
    const isInside = (id: string) => at(id) >= start && at(id) < end;
    const [fromMs, untilMs] = [index === 0 ? 0 : words[0]!.startMs, edl.words[end]?.startMs ?? Infinity];
    const inner: EdlV1 = {
      ...edl,
      words,
      overlays: edl.overlays.filter(({ anchorWordId }) => isInside(anchorWordId)),
      sfx: edl.sfx.filter(({ anchorWordId }) => isInside(anchorWordId)),
      ...(edl.facts ? { facts: edl.facts.filter(({ wordIds }) => wordIds.every(isInside)) } : {}),
    };
    if (edl.scenes) {
      const own = edl.scenes.filter(({ firstWordId }) => isInside(firstWordId));
      const ids = new Set(own.map(({ id }) => id));
      // The object that it returns to may be in another part.
      inner.scenes = own.map((scene) => (scene.returnsTo !== null && !ids.has(scene.returnsTo) ? { ...scene, returnsTo: null } : scene));
    }
    return {
      ...context,
      edl: inner,
      analysis: { ...analysis, silences: analysis.silences.filter(({ startMs, endMs }) => endMs > fromMs && startMs < untilMs) },
      place: { index, count: starts.length, before: textOf(edl.words.slice(0, start)), after: textOf(edl.words.slice(end)), clips, graphics },
    };
  });
}

/** The part that says this word. */
export const partWith = (parts: readonly PlanContext[], wordId: string | undefined) =>
  parts.find(({ edl }) => edl.words.some(({ id }) => id === wordId)) ?? parts[0]!;

/** Gives the ideas of a part numbers that no other part uses. */
function renumber(groups: readonly Group[], from: number): Group[] {
  const names = new Map(groups.map(({ id }, index) => [id, `g${from + index + 1}`]));
  return groups.map((group) => ({
    ...group,
    id: names.get(group.id)!,
    needs: group.needs.flatMap((need) => names.get(need) ?? []),
    operations: group.operations.map((operation) => {
      if (operation.op !== "add_scene" || !operation.scene.returnsTo?.startsWith("group:")) return operation;
      const name = names.get(operation.scene.returnsTo.slice("group:".length));
      return { ...operation, scene: { ...operation.scene, returnsTo: name ? `group:${name}` : null } };
    }),
  }));
}

/** One plan from the plans of all parts. What does not work in the whole video is left out. */
export function joinParts(context: PlanContext, readings: readonly PlanReading[]): PlanReading {
  const summary = readings.flatMap((reading) => reading.summary ?? []).join(" ");
  const footage = readings.flatMap((reading) => reading.footage);
  const wanted = readings.flatMap((reading) => reading.graphics);
  const graphics = wanted.slice(0, MAX_GENERATED);
  let count = 0;
  const all = readings.flatMap(({ groups }) => {
    const named = renumber(wanted.slice(MAX_GENERATED).reduce((list, { assetId }) => list.map((group) => settleGraphic(group, assetId, null)), groups), count);
    count += groups.length;
    return named;
  });
  all.sort((a, b) => ORDER[a.kind] - ORDER[b.kind]);
  let groups: Group[] = [];
  let dropped = readings.reduce((sum, reading) => sum + reading.dropped, 0);
  for (const group of all) {
    const next = [...groups, group];
    const isWhole = next.length <= MAX_PLAN_GROUPS && group.needs.every((need) => groups.some(({ id }) => id === need));
    const sure = firstChoice(groups);
    const isDoubtful = group.uncertain || group.needs.some((need) => !sure.has(need));
    const together = withNeeds(next, isDoubtful ? new Set() : sure, group.id);
    const result = isWhole ? applyGroups(context, { summary: "x", groups: next, footage, graphics }, together).result : null;
    // Where two parts meet, each may have shown the same without knowing of the other.
    const firstWordId = sceneOf(group)?.firstWordId;
    if (result?.ok && (firstWordId === undefined || repetition(result.edl, firstWordId) === null)) groups = next;
    else dropped += 1;
  }
  return {
    summary: summary.length > MAX_REASON_LENGTH ? `${summary.slice(0, MAX_REASON_LENGTH - 1)}…` : summary || null,
    groups, footage: shownOf(groups, footage), graphics: shownOf(groups, graphics), problems: [], dropped, refused: [], dull: [],
  };
}
