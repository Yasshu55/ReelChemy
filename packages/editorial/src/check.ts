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
const without = (value: Json, key: string): Json => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key));

/**
 * Settles what has one obvious meaning, so that it costs no second call:
 * missing empty fields, long sentences and the short names of images.
 */
function tidyScene(scene: Json, images: readonly PlanImage[]): Json {
  const idOf = new Map(images.map(({ id }, index) => [imageName(index), id]));
  const elements = Array.isArray(scene.elements) ? scene.elements : [];
  const heading = typeof scene.heading === "string" ? scene.heading : null;
  return {
    // A scene never carries an ID of its own.
    ...without(scene, "id"),
    purpose: clip(scene.purpose, 120),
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
    reveals: (Array.isArray(scene.reveals) ? scene.reveals : []).map((reveal: unknown) =>
      isObject(reveal) ? { part: 0, sound: null, ...reveal } : reveal,
    ),
    returnsTo: typeof scene.returnsTo === "string" ? scene.returnsTo : null,
  };
}

function tidyGroup(group: unknown, images: readonly PlanImage[]): unknown {
  if (!isObject(group)) return group;
  const operations = Array.isArray(group.operations) ? group.operations : [];
  return {
    needs: [],
    uncertain: false,
    ...group,
    reason: clip(group.reason, MAX_REASON_LENGTH),
    operations: operations.map((operation: unknown) =>
      isObject(operation) && operation.op === "add_scene" && isObject(operation.scene)
        ? { ...operation, scene: tidyScene(operation.scene, images) }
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

const plain = (text: string) => text.toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{M}\p{N}']+/gu, "");
const NEGATIONS = new Set(["no", "not", "never", "none", "nothing", "nobody", "without", "cannot"]);
const isWeighty = (text: string) => mentionsNumber(text) || NEGATIONS.has(plain(text)) || plain(text).endsWith("n't");

/**
 * Whether the removed words are said again right next to them. Otherwise the
 * cut takes something out of the story, and the user has to look at it, no
 * matter how sure the model is.
 */
function isRetake(heard: readonly WordToken[], removed: ReadonlySet<string>): boolean {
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
    if (!isRepeated) return false;
    start = end;
  }
  return true;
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
  if (group.kind === "captions") {
    const heard = placeWords(after).map(({ word }) => word);
    const strong = heard.filter(({ emphasis }) => emphasis !== "none");
    return heard.length >= 8 && strong.length > heard.length * MAX_EMPHASIS_SHARE
      ? "more than half of the words are emphasized"
      : null;
  }
  return null;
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
  unknown_word: "This word ID does not exist.",
  unknown_fact: "This is not one of the facts, or its words were removed.",
  unknown_asset: "There is no such image.",
  unknown_scene: "There is no such scene.",
  unknown_gap: "There is no such pause.",
  user_choice: "The user chose this. Leave it.",
  zero_frames: "This would remove the whole video.",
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
}

const ORDER: Record<GroupKind, number> = { cut: 0, captions: 1, scene: 2 };

/** `others` are ideas that stay. The new ones must work together with them. */
export function readPlan(text: string, context: PlanContext, others: readonly Group[] = []): PlanReading {
  const { edl, images } = context;
  const answer = PlanAnswerSchema.safeParse(tidyAnswer(parseJson(text)));
  if (!answer.success) {
    const issue = answer.error.issues[0];
    const problem = parseJson(text) === undefined ? "It is not valid JSON." : `${issue?.path.join(".") || "answer"}: ${issue?.message}`;
    return { summary: null, groups: [], problems: [problem], dropped: 0 };
  }

  const { summary, groups: raw } = answer.data;
  const problems: string[] = [];
  const read = raw.flatMap((value, position) => {
    const parsed = GroupAnswerSchema.safeParse(tidyGroup(value, images));
    if (!parsed.success) {
      const issues = parsed.error.issues.slice(0, 3).map(({ path, message }) => `${path.join(".")}: ${message}`);
      problems.push(`groups.${position}: ${issues.join("; ")}`);
      return [];
    }
    const { needs, ...rest } = parsed.data;
    const operations = uprightFigures(rest.operations, edl);
    if (operations.length === 0) return [];
    const group: Group = { ...rest, operations, id: `g${position + 1}`, needs: needs.map((need) => `g${need + 1}`) };
    return [{ position, group: { ...group, operations: operations.map((op) => nameGroups(op, edl)) } }];
  });
  read.sort((a, b) => ORDER[a.group.kind] - ORDER[b.group.kind] || a.position - b.position);

  let groups: Group[] = [...others];
  const heard = placeWords(edl).map(({ word }) => word);
  const countScenes = (list: readonly Group[]) =>
    list.flatMap(({ operations }) => operations).filter(({ op }) => op === "add_scene").length;
  for (const { position, group } of read) {
    const next = [...groups, group];
    const refuse = (reason: string) => problems.push(`groups.${position}: ${reason}`);
    if (group.needs.some((id) => !groups.some((earlier) => earlier.id === id))) {
      refuse("it needs a group that comes later or cannot be used");
      continue;
    }
    if (next.flatMap(({ operations }) => operations).length > MAX_OPERATIONS || countScenes(next) > MAX_SCENES) {
      refuse(`all groups together have at most ${MAX_OPERATIONS} operations and ${MAX_SCENES} scenes`);
      continue;
    }
    // A doubtful cut may contradict a scene. The user chooses between them.
    const sure = firstChoice(groups);
    const isDoubtful = group.needs.some((id) => !sure.has(id));
    const together = withNeeds(next, isDoubtful ? new Set() : sure, group.id);
    const { result } = applyGroups(context, { summary, groups: next }, together);
    if (!result.ok) {
      const { code, reference, message } = result.error;
      refuse(`${ADVICE[code] ?? message}${reference ? ` (${reference.slice(0, 60)})` : ""}`);
      continue;
    }
    const doubt = objection(group, edl, result.edl);
    if (doubt) {
      refuse(doubt);
      continue;
    }
    if (group.kind === "cut" && !isRetake(heard, new Set(removedWords(group)))) {
      groups = [...groups, { ...group, uncertain: true }];
    } else {
      groups = next;
    }
  }
  const added = groups.slice(others.length);
  return { summary, groups: added, problems, dropped: raw.length - added.length };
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
