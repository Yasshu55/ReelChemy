import {
  type Analysis,
  applyPatch,
  type EdlOperation,
  type EdlV1,
  mentionsNumber,
  type PatchErrorCode,
  placeWords,
  ScenePatchSchema,
  type WordToken,
} from "@reelchemy/edl";
import {
  firstChoice,
  type Group,
  GroupAnswerSchema,
  type GroupKind,
  MAX_OPERATIONS,
  MAX_REASON_LENGTH,
  MAX_SCENES,
  type Plan,
  PlanAnswerSchema,
  sceneOf,
  toPatch,
  withNeeds,
} from "./plan.ts";
import { imageName, type PlanImage } from "./video.ts";

/*
 * Reads the answer of a model (SPEC.md §6.7). It is untrusted: every idea must
 * pass the contract and then the reducer, on top of those before it. An idea
 * that fails is named, so the model can repair it or it can be left out.
 */

export interface PlanContext {
  edl: EdlV1;
  analysis: Analysis;
  images: readonly PlanImage[];
  /** Added scenes and their IDs are made from it. */
  proposalId: string;
}

/** Applies some groups of a plan the way an approval does. */
export function applyGroups(
  { edl, analysis, images, proposalId }: PlanContext,
  plan: Pick<Plan, "summary" | "groups">,
  accepted: ReadonlySet<string>,
) {
  const { patch, operationIndexes } = toPatch(plan, accepted);
  const result = applyPatch(edl, patch, analysis, proposalId, {
    requestedBy: "director",
    assetIds: images.map(({ id }) => id),
    operationIndexes,
  });
  return { patch, result };
}

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const clip = (value: unknown, length: number) =>
  typeof value === "string" && value.trim().length > length ? `${value.trim().slice(0, length - 1)}…` : value;
/** A word without its punctuation, to compare it. */
const plain = (text: string) => text.toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}\p{N}']+/gu, "");
const without = (value: Json, key: string): Json => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

/**
 * Settles what has one obvious meaning, so that it costs no second call:
 * missing empty fields, long sentences and the short names of images.
 */
function tidyScene(scene: Json, { edl, images }: PlanContext): Json {
  const idOf = new Map(images.map(({ id }, index) => [imageName(index), id]));
  const elements = (Array.isArray(scene.elements) ? scene.elements : []).map((element: unknown) => findWords(element, edl.words));
  const heading = typeof scene.heading === "string" ? scene.heading : null;
  const reveals = tidyReveals(scene.reveals, elements);
  const used = [
    isObject(scene.framing) ? scene.framing.wordId : null,
    ...reveals.map((reveal) => (isObject(reveal) ? reveal.wordId : null)),
    ...elements.flatMap((element: unknown) => (isObject(element) && Array.isArray(element.wordIds) ? (element.wordIds as unknown[]) : [])),
  ];
  return {
    // A scene never carries an ID of its own.
    ...without(tidyEnds(scene, edl.words, used), "id"),
    purpose: clip(scene.purpose, 120),
    // Beside a graphic, words alone leave an empty page until they are said.
    layout: elements.length > 0 && elements.every((one: unknown) => isObject(one) && one.kind === "takeaway") ? "speaker" : scene.layout,
    framing: isObject(scene.framing) ? { wordId: null, ...scene.framing } : { move: "hold", wordId: null },
    // A title is decoration. A bad one is left out rather than repaired.
    heading: heading !== null && ScenePatchSchema.safeParse({ heading }).success ? heading : null,
    elements: elements.map((element: unknown) => {
      if (!isObject(element)) return element;
      const { assetId } = element;
      return {
        version: 1,
        ...element,
        ...(typeof assetId === "string" ? { assetId: idOf.get(assetId) ?? assetId } : {}),
        ...(element.kind === "comparison" ? { result: isObject(element.result) ? { factId: null, ...element.result } : null } : {}),
      };
    }),
    reveals,
    returnsTo: typeof scene.returnsTo === "string" ? scene.returnsTo : null,
  };
}

/**
 * Models copy text well and miscount IDs. So where an answer also says the
 * words, they decide, and the IDs only tell which of several places is meant.
 */
function findWords(value: unknown, words: readonly WordToken[]): unknown {
  if (!isObject(value) || !("says" in value)) return value;
  const rest = without(value, "says");
  const wanted = typeof value.says === "string" ? value.says.split(/\s+/).map(plain).filter(Boolean) : [];
  if (wanted.length === 0 || !Array.isArray(value.wordIds)) return rest;
  const near = words.findIndex(({ id }) => id === (value.wordIds as unknown[])[0]);
  const places = words.flatMap((_, start) =>
    wanted.every((text, offset) => plain(words[start + offset]?.text ?? "") === text) ? [start] : [],
  );
  const [place] = places.sort((a, b) => Math.abs(a - near) - Math.abs(b - near));
  return place === undefined ? rest : { ...rest, wordIds: words.slice(place, place + wanted.length).map(({ id }) => id) };
}

/** Ends a clause, so that a cut or a scene can begin or end there. */
const endsClause = (text: string) => /[.,;:!?…।—]["'”’)]*$/u.test(text);
/** A scene that misses the end of a clause by this much is moved there. */
const MAX_NUDGE_WORDS = 3;

/** Moves the ends of a scene to where a clause starts and ends, if that is near. */
function tidyEnds(scene: Json, words: readonly WordToken[], used: readonly unknown[]): Json {
  const at = (id: unknown) => words.findIndex((word) => word.id === id);
  const [first, last] = [at(scene.firstWordId), at(scene.lastWordId)];
  if (first < 0 || last < first) return scene;
  const isEnd = (index: number) => index < 0 || endsClause(words[index]?.text ?? "");
  const nudges = Array.from({ length: MAX_NUDGE_WORDS + 1 }, (_, i) => i);
  // Both look ahead first, so that two scenes that meet still meet.
  const nearest = (isRight: (index: number) => boolean, from: number) =>
    [...nudges.map((n) => from + n), ...nudges.map((n) => from - n)].find((index) => index >= 0 && index < words.length && isRight(index)) ?? from;
  let start = nearest((index) => isEnd(index - 1), first);
  let end = nearest(isEnd, last);
  const positions = used.map(at).filter((index) => index >= first && index <= last);
  if (positions.some((index) => index < start)) start = first;
  if (positions.some((index) => index > end)) end = last;
  if (end <= start) return scene;
  return { ...scene, firstWordId: words[start]!.id, lastWordId: words[end]!.id };
}

/** A part without a reveal is there from the start, so a wrong one can go. */
function tidyReveals(reveals: unknown, elements: readonly unknown[]): unknown[] {
  const seen = new Set<string>();
  return (Array.isArray(reveals) ? reveals : []).flatMap((value: unknown) => {
    if (!isObject(value)) return [value];
    const reveal: Json = { part: 0, sound: null, ...value };
    const element = elements[Number(reveal.element)];
    const factIds = isObject(element) && Array.isArray(element.factIds) ? element.factIds.length : 0;
    const parts = !isObject(element) ? 0 : element.kind === "comparison" ? factIds + (isObject(element.result) ? 1 : 0) : 1;
    const key = `${String(reveal.element)}.${String(reveal.part)}`;
    if (seen.has(key) || !(Number(reveal.part) < parts)) return [];
    seen.add(key);
    return [reveal];
  });
}

/** More words than this are a sentence, and nothing stands out in it. */
const MAX_PHRASE_WORDS = 5;

/**
 * One operation for each kind of look, because a model names every phrase on
 * its own. Phrases that are too long are left out.
 */
function tidyCaptions(operations: readonly unknown[], words: readonly WordToken[]): unknown[] {
  const at = new Map(words.map(({ id }, index) => [id, index]));
  const looks = new Map<string, Json & { wordIds: unknown[] }>();
  const others: unknown[] = [];
  for (const operation of operations) {
    const wordIds = isObject(operation) ? operation.wordIds : null;
    if (!isObject(operation) || !Array.isArray(wordIds)) {
      others.push(operation);
      continue;
    }
    const isPlain = operation.emphasis === "none" || operation.lettering === "sans";
    const phrases: unknown[][] = [];
    for (const id of wordIds as unknown[]) {
      const before = phrases.at(-1)?.at(-1);
      if (before !== undefined && at.get(String(before)) === (at.get(String(id)) ?? -1) - 1) phrases.at(-1)!.push(id);
      else phrases.push([id]);
    }
    const kept = phrases.filter((phrase) => isPlain || phrase.length <= MAX_PHRASE_WORDS).flat();
    if (kept.length === 0) continue;
    const key = [operation.op, operation.emphasis, operation.lettering].join();
    const look = looks.get(key) ?? { ...operation, wordIds: [] };
    looks.set(key, { ...look, wordIds: [...new Set([...look.wordIds, ...kept])] });
  }
  // What stops standing out comes first, so that it never undoes a choice.
  const isPlain = (look: Json) => look.emphasis === "none" || look.lettering === "sans";
  const all = [...looks.values()];
  return [...others, ...all.filter(isPlain), ...all.filter((look) => !isPlain(look))];
}

function tidyGroup(group: unknown, context: PlanContext): unknown {
  if (!isObject(group)) return group;
  const { words } = context.edl;
  const given = (Array.isArray(group.operations) ? group.operations : []).map((operation: unknown) => findWords(operation, words));
  const operations = group.kind === "captions" ? tidyCaptions(given, words) : given;
  return {
    needs: [],
    uncertain: false,
    ...group,
    reason: clip(group.reason, MAX_REASON_LENGTH),
    operations: operations.map((operation: unknown) =>
      isObject(operation) && operation.op === "add_scene" && isObject(operation.scene)
        ? { ...operation, scene: tidyScene(operation.scene, context) }
        : operation,
    ),
  };
}

/** Some models wrap JSON in a code block or a sentence. */
function parseJson(text: string): unknown {
  const body = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/* --------------------------------- Cuts ----------------------------------- */

const NEGATIONS = new Set(["no", "not", "never", "none", "nothing", "nobody", "without", "cannot"]);
const isWeighty = (text: string) => mentionsNumber(text) || NEGATIONS.has(plain(text)) || plain(text).endsWith("n't");

/**
 * Whether the removed words are said again right next to them. Otherwise the
 * cut takes something out of the story, and the user has to look at it, no
 * matter how sure the model is. "broken" means that it also leaves half a
 * sentence behind, which nobody wants to hear.
 */
function judgeCut(heard: readonly WordToken[], removed: ReadonlySet<string>): "retake" | "loss" | "broken" {
  const hasClauses = heard.some(({ text }) => endsClause(text));
  let judgement: "retake" | "loss" = "retake";
  for (let start = 0; start < heard.length; start += 1) {
    if (!removed.has(heard[start]!.id)) continue;
    let end = start;
    while (end < heard.length && removed.has(heard[end]!.id)) end += 1;
    const run = heard.slice(start, end).filter(({ isFiller }) => !isFiller).map(({ text }) => text);
    const reach = run.length + 3;
    const sides = [heard.slice(end, end + reach), heard.slice(Math.max(0, start - reach), start)].map(
      (words) => new Set(words.filter(({ id }) => !removed.has(id)).map(({ text }) => plain(text))),
    );
    const isRepeated = sides.some(
      (side) =>
        run.filter((text) => side.has(plain(text))).length >= 0.6 * run.length &&
        run.every((text) => !isWeighty(text) || side.has(plain(text))),
    );
    if (!isRepeated) {
      const isWhole = (start === 0 || endsClause(heard[start - 1]!.text)) && endsClause(heard[end - 1]!.text);
      if (hasClauses && !isWhole) return "broken";
      judgement = "loss";
    }
    start = end;
  }
  return judgement;
}

/** Whether a cut takes out only what is said again right next to it. */
export function isSaidAgain(group: Pick<Group, "operations">, edl: EdlV1): boolean {
  const heard = placeWords(edl).map(({ word }) => word);
  return judgeCut(heard, new Set(removedWords(group))) === "retake";
}

/** The words that a group removes. */
export function removedWords({ operations }: Pick<Group, "operations">): string[] {
  return operations.flatMap((operation) =>
    operation.op === "toggle_words_deleted" && operation.deleted ? operation.wordIds : [],
  );
}

/** At most this share of the words may stand out, or none does. */
const MAX_EMPHASIS_SHARE = 0.5;

/** Rules of good editing that the reducer does not know. Null if it is fine. */
function objection(group: Pick<Group, "kind" | "operations">, { words: all }: EdlV1, after: EdlV1): string | null {
  if (group.kind === "cut") {
    const words = new Map(all.map((word) => [word.id, word]));
    const guessed = removedWords(group).find((id) => words.get(id)?.timing === "interpolated");
    return guessed ? `${guessed} has an estimated time and must stay` : null;
  }
  if (group.kind === "scene") return sceneObjection(group, after);
  if (group.kind === "captions") {
    const heard = placeWords(after).map(({ word }) => word);
    const strong = heard.filter(({ emphasis }) => emphasis !== "none");
    return heard.length >= 8 && strong.length > heard.length * MAX_EMPHASIS_SHARE
      ? "more than half of the words are emphasized"
      : null;
  }
  return null;
}

/** Rules for a scene that the reducer does not know. Null if it is fine. */
function sceneObjection(group: Pick<Group, "operations">, after: EdlV1): string | null {
  const heard = placeWords(after).map(({ word }) => word.id);
  for (const element of sceneOf(group)?.elements ?? []) {
    if (element.kind !== "takeaway") continue;
    const first = heard.indexOf(element.wordIds[0]!);
    if (element.wordIds.some((id, index) => heard[first + index] !== id)) {
      return "the words of a takeaway must follow each other, as the speaker says them";
    }
  }
  return null;
}

/** A scene that shows just what is there without it. */
function isIdle({ kind, operations }: Pick<Group, "kind" | "operations">): boolean {
  const scene = sceneOf({ operations });
  if (kind !== "scene" || !scene || operations.length > 1) return false;
  return scene.layout === "speaker" && scene.framing.move === "hold" && scene.elements.length === 0 && scene.heading === null;
}

/** Handwriting makes figures hard to read, so they stay upright. */
function uprightFigures(operations: readonly EdlOperation[], edl: EdlV1): EdlOperation[] {
  const figures = new Set(edl.words.filter(({ text }) => mentionsNumber(text)).map(({ id }) => id));
  return operations.flatMap((operation) => {
    if (operation.op !== "set_word_lettering" || operation.lettering !== "script") return [operation];
    const wordIds = operation.wordIds.filter((id) => !figures.has(id));
    return wordIds.length > 0 ? [{ ...operation, wordIds }] : [];
  });
}

/* --------------------------------- Plans ---------------------------------- */

/** Why the reducer refused, in words that help a model to do better. */
const ADVICE: Partial<Record<PatchErrorCode, string>> = {
  unknown_word: "This is not the ID of a word. Pauses are already cut and cannot be removed as words.",
  unknown_fact: "This is not one of the facts, or its words were removed.",
  unknown_asset: "There is no such image.",
  unknown_scene: "There is no such scene.",
  unknown_gap: "There is no such pause.",
  user_choice: "The user chose this. Leave it.",
  zero_frames: "This would remove the whole video.",
};

/** The same for the messages of the schemas. */
const HINTS: Record<string, string> = {
  "this layout needs an element":
    "this layout needs an element. Add a takeaway of words that are said in this scene, or use the layout \"speaker\" with a movement",
  "Too small: expected array to have >=1 items": "nothing is left here. If this was emphasis, choose phrases of 1 to 4 words, not whole sentences",
  "Invalid UUID": "there is no such image. Use a takeaway instead, or leave the group out",
};

export interface PlanReading {
  /** Null if the answer has no usable form at all. */
  summary: string | null;
  /** The ideas that hold together, cuts first. */
  groups: Group[];
  /** One line for everything that was refused. */
  problems: string[];
  /** How many ideas were refused. */
  dropped: number;
  /** The positions of those, for a repair of only them. */
  refused: number[];
}

const ORDER: Record<GroupKind, number> = { cut: 0, captions: 1, scene: 2 };

/**
 * `others` are ideas that stay. The new ones must work together with them.
 * `positions` says which ideas of an earlier answer these ones correct.
 */
export function readPlan(
  text: string,
  context: PlanContext,
  others: readonly Group[] = [],
  positions: readonly number[] = [],
): PlanReading {
  const { edl } = context;
  const answer = PlanAnswerSchema.safeParse(tidyAnswer(parseJson(text)));
  if (!answer.success) {
    const issue = answer.error.issues[0];
    const problem = parseJson(text) === undefined ? "It is not valid JSON." : `${issue?.path.join(".") || "answer"}: ${issue?.message}`;
    return { summary: null, groups: [], problems: [problem], dropped: 0, refused: [] };
  }

  const { summary, groups: raw } = answer.data;
  const problems: string[] = [];
  const refused: number[] = [];
  const refuse = (position: number, reason: string) => {
    problems.push(`groups.${position}: ${reason}`);
    refused.push(position);
  };
  const read = raw.flatMap((value, index) => {
    const position = positions[index] ?? index;
    const parsed = GroupAnswerSchema.safeParse(tidyGroup(value, context));
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 3).map(({ path, message }) => `${path.join(".")}: ${HINTS[message] ?? message}`);
      refuse(position, issues.join("; "));
      return [];
    }
    const { needs, ...rest } = parsed.data;
    const operations = uprightFigures(rest.operations, edl);
    if (operations.length === 0 || isIdle({ ...rest, operations })) return [];
    const group: Group = { ...rest, operations, id: `g${position + 1}`, needs: needs.map((need) => `g${need + 1}`) };
    return [{ position, group: { ...group, operations: operations.map((op) => nameGroups(op, edl)) } }];
  });
  read.sort((a, b) => ORDER[a.group.kind] - ORDER[b.group.kind] || a.position - b.position);

  let groups: Group[] = [...others];
  const heard = placeWords(edl).map(({ word }) => word);
  const countScenes = (list: readonly Group[]) =>
    list.flatMap(({ operations }) => operations).filter(({ op }) => op === "add_scene").length;
  for (const { position, group: given } of read) {
    // Models name needs too freely. What really does not work alone fails below.
    // In corrections the positions mean another answer.
    const needs = given.needs.filter(
      (id) => positions.length === 0 && groups.some((earlier) => earlier.id === id && earlier.kind !== "captions"),
    );
    const group = { ...given, needs };
    const next = [...groups, group];
    if (next.flatMap(({ operations }) => operations).length > MAX_OPERATIONS || countScenes(next) > MAX_SCENES) {
      refuse(position, `all groups together have at most ${MAX_OPERATIONS} operations and ${MAX_SCENES} scenes`);
      continue;
    }
    // A doubtful cut may contradict a scene. The user chooses between them.
    const sure = firstChoice(groups);
    const isDoubtful = group.needs.some((id) => !sure.has(id));
    const together = withNeeds(next, isDoubtful ? new Set() : sure, group.id);
    const { result } = applyGroups(context, { summary, groups: next }, together);
    if (!result.ok) {
      const { code, reference, message } = result.error;
      refuse(position, `${ADVICE[code] ?? message}${reference ? ` (${reference.slice(0, 60)})` : ""}`);
      continue;
    }
    const doubt = objection(group, edl, result.edl);
    if (doubt) {
      refuse(position, doubt);
      continue;
    }
    const judgement = group.kind === "cut" ? judgeCut(heard, new Set(removedWords(group))) : "retake";
    if (judgement === "broken") {
      refuse(position, "nothing here is said twice, and the cut leaves half a sentence. Leave the group out or cut whole clauses");
      continue;
    }
    groups = judgement === "loss" ? [...groups, { ...group, uncertain: true }] : next;
  }
  const added = groups.slice(others.length);
  return { summary, groups: added, problems, dropped: refused.length, refused };
}

/**
 * Reads corrections of the refused ideas and puts them next to the good ones.
 * A model may send its whole plan again instead. Then the better one counts.
 */
export function readCorrections(text: string, context: PlanContext, first: PlanReading): PlanReading {
  const whole = readPlan(text, context);
  if (whole.summary === null) return first;
  const count = whole.groups.length + whole.refused.length;
  if (count > first.refused.length) {
    // Its summary tends to be about the repair.
    return whole.groups.length >= first.groups.length ? { ...whole, summary: first.summary } : first;
  }
  const { groups: corrected, problems } = readPlan(text, context, first.groups, first.refused);
  const numberOf = ({ id }: Group) => Number(id.slice(1));
  const groups = [...first.groups, ...corrected].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || numberOf(a) - numberOf(b));
  // They were tried last, but are applied in this order.
  if (!applyGroups(context, { summary: first.summary ?? "", groups }, firstChoice(groups)).result.ok) return first;
  return { ...first, groups, problems, dropped: first.refused.length - corrected.length };
}

const tidyAnswer = (value: unknown): unknown =>
  isObject(value) ? { ...value, summary: clip(value.summary, MAX_REASON_LENGTH) } : value;

/** Turns "group:2", counted from 0, into the ID of that group. */
function nameGroups(operation: EdlOperation, edl: EdlV1): EdlOperation {
  if (operation.op !== "add_scene") return operation;
  const { returnsTo } = operation.scene;
  const position = /^group:(\d+)$/.exec(returnsTo ?? "")?.[1];
  const isKnown = edl.scenes?.some(({ id }) => id === returnsTo);
  const named = position !== undefined ? `group:g${Number(position) + 1}` : isKnown ? returnsTo : null;
  return { ...operation, scene: { ...operation.scene, returnsTo: named } };
}
