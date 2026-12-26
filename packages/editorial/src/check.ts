import {
  type Analysis,
  applyPatch,
  assetIdsOf,
  type BuiltInElement,
  builtIn,
  type EdlOperation,
  type EdlV1,
  extractFacts,
  FPS,
  MAX_FULL_CLIPS,
  MAX_GENERATED,
  MAX_GRAPHIC_FRAMES,
  mentionsNumber,
  type PatchErrorCode,
  partsOf,
  type Scene,
  type SceneElement,
  phrasesOfElement,
  placeWords,
  rowsOf,
  SceneElementSchema,
  ScenePatchSchema,
  sceneStatus,
  type Transition,
  TRANSITIONS,
  type WordToken,
} from "@reelchemy/edl";
import {
  type Footage,
  FootageSchema,
  firstChoice,
  type Graphic,
  GraphicSchema,
  type Group,
  GroupAnswerSchema,
  type GroupKind,
  MAX_ANSWER_OPERATIONS,
  MAX_ANSWER_SCENES,
  MAX_FOOTAGE,
  MAX_REASON_LENGTH,
  type Plan,
  PlanAnswerSchema,
  sceneOf,
  toPatch,
  withNeeds,
} from "./plan.ts";
import { parseJson } from "./json.ts";
import type { PartPlace } from "./parts.ts";
import type { Critique, Storyboard } from "./think.ts";
import { imageName, markName, type PlanImage } from "./video.ts";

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
  /** Names a clip that is still to be found. Without it, no scene may ask for one. */
  newClipId?: () => string;
  /** Clips that were asked for already. */
  footage?: readonly Footage[];
  /** Names a graphic that a model will write. Without it, no scene may ask for one. */
  newGraphicId?: () => string;
  /** Graphics that were asked for already. */
  graphics?: readonly Graphic[];
  /** Set if this is only a part of a longer video. */
  place?: PartPlace;
  /** The rules of the style, for the model. What it may use is in the document. */
  guide?: string | undefined;
  /** What the model made of the whole speech before it planned. */
  story?: Storyboard | undefined;
}

/** Applies some groups of a plan the way an approval does. */
export function applyGroups(
  { edl, analysis, images, proposalId, footage = [], graphics = [] }: PlanContext,
  plan: Pick<Plan, "summary" | "groups" | "footage" | "graphics">,
  accepted: ReadonlySet<string>,
) {
  const { patch, operationIndexes } = toPatch(plan, accepted);
  const result = applyPatch(edl, patch, analysis, proposalId, {
    requestedBy: "director",
    assetIds: [...images.map(({ id }) => id), ...[...footage, ...(plan.footage ?? []), ...graphics, ...(plan.graphics ?? [])].map(({ assetId }) => assetId)],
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
const without = <T extends object, K extends string>(value: T, key: K) => Object.fromEntries(Object.entries(value).filter(([k]) => k !== key)) as Omit<T, K>;

/** What an answer asks for that is not there yet. */
interface Wanted {
  footage: Footage[];
  graphics: Graphic[];
}

/** What may stand in for a generated graphic. The others need a layout of their own or a file that is still to be found. */
export const STAND_INS: readonly BuiltInElement["kind"][] = ["evidence", "asset", "paper_stack", "comparison", "figure", "list", "phrase", "contrast", "steps", "curve", "icons", "chat"];
const DRAWN_LAYOUTS: readonly unknown[] = ["split", "corner", "graphic"];

/**
 * Settles what has one obvious meaning, so that it costs no second call:
 * missing empty fields, long sentences and the short names of images.
 */
function tidyScene(scene: Json, context: PlanContext, wanted: Wanted): Json {
  const { edl } = context;
  const given: unknown[] = Array.isArray(scene.elements) ? scene.elements : [];
  // A graphic that is drawn for the scene stands alone. Elsewhere what stands in for it is used at once.
  const canDraw = given.length === 1 && DRAWN_LAYOUTS.includes(scene.layout);
  const all = given.map((element) => tidyElement(element, canDraw ? context : without(context, "newGraphicId"), wanted));
  // They fill the picture, so nothing else fits next to them.
  const alone = all.find((element: unknown) => isObject(element) && (element.kind === "giant" || element.kind === "chapter"));
  const [giant, chapter] = ["giant", "chapter"].map((kind) => isObject(alone) && alone.kind === kind);
  const elements = alone ? [alone] : all;
  const only = (...kinds: unknown[]) => elements.length > 0 && elements.every((one: unknown) => isObject(one) && kinds.includes(one.kind));
  const isFilling = only("clip") && elements.length <= (scene.layout === "cover" ? MAX_FULL_CLIPS : scene.layout === "band" ? 1 : 0);
  const isDrawn = all.some((element) => isObject(element) && element.kind === "generated");
  const heading = isDrawn ? null : typeof scene.heading === "string" ? scene.heading : null;
  const reveals = alone ? [] : tidyReveals(scene.reveals, elements);
  const used = [
    isObject(scene.framing) ? scene.framing.wordId : null,
    ...reveals.map((reveal) => (isObject(reveal) ? reveal.wordId : null)),
    ...elements.flatMap((element: unknown) => {
      const read = SceneElementSchema.safeParse(element);
      return read.success ? phrasesOfElement(read.data).flat() : [];
    }),
  ];
  const tidied: Json = {
    // A scene never carries an ID of its own.
    ...without(without(tidyEnds(scene, edl.words, used), "id"), "transition"),
    // Decoration too. Null and names that do not exist mean the usual one.
    ...(TRANSITIONS.includes(scene.transition as Transition) ? { transition: scene.transition } : {}),
    purpose: clip(scene.purpose, 120),
    // Beside a graphic, words alone leave an empty page until they are said.
    // The other way round, a graphic would lie on the face.
    layout: chapter ? "graphic" : giant || only("takeaway", "card") ? "speaker" : scene.layout === "speaker" && elements.length > 0 && !only("takeaway", "card") ? "split" : scene.layout,
    framing: isObject(scene.framing) ? { wordId: null, ...scene.framing } : { move: "hold", wordId: null },
    // A title is decoration. A bad one is left out rather than repaired.
    heading: heading !== null && ScenePatchSchema.safeParse({ heading }).success ? heading : null,
    // The layout says how large a clip is.
    elements: elements.map((element: unknown) => (isObject(element) && element.kind === "clip" ? { ...(isFilling ? element : without(element, "labelWordIds")), treatment: isFilling ? "full" : "photo" } : element)),
    reveals,
    returnsTo: typeof scene.returnsTo === "string" ? scene.returnsTo : null,
  };
  // Pictures that fill the frame and chapters are never empty.
  return alone || isFilling || tidied.layout === "speaker" ? tidied : openOnContent(tidied, edl.words);
}

function tidyElement(value: unknown, context: PlanContext, wanted: Wanted): unknown {
  if (!isObject(value)) return value;
  const { edl, images, newClipId, newGraphicId, graphics = [], place } = context;
  const { words } = edl;
  const idOf = (name: unknown) => images.find((_, index) => imageName(index) === name)?.id ?? name;
  let element = findWords({ version: 1, ...value }, words);
  if (!isObject(element)) return element;
  /** The words of a second line have a name of their own. */
  const phrase = (from: Json, name: string) => {
    const { [`${name}Says`]: says, [`${name}WordIds`]: wordIds, ...rest } = from;
    const found = Array.isArray(wordIds) && wordIds.length > 0 ? findWords({ ...(says === undefined ? {} : { says }), wordIds }, words) : null;
    return { ...rest, [`${name}WordIds`]: isObject(found) ? found.wordIds : null };
  };
  switch (element.kind) {
    case "asset":
      return { ...element, assetId: idOf(element.assetId) };
    case "comparison":
      return { ...element, result: isObject(element.result) ? { factId: null, ...element.result } : null };
    case "evidence": {
      const pictures = (Array.isArray(element.pictures) ? element.pictures : []).map((picture: unknown) => {
        if (!isObject(picture)) return picture;
        const mark = isObject(picture.mark) ? picture.mark : null;
        const seen = images.find((_, index) => imageName(index) === picture.assetId)?.seen;
        const region = seen?.marks.find((_, index) => markName(index) === mark?.name)?.region;
        // The spot comes from the look at the picture. A model cannot invent one.
        return { assetId: idOf(picture.assetId), mark: mark && region ? { region, as: mark.as === "highlight" ? "highlight" : "circle" } : null };
      });
      return { ...element, pictures };
    }
    case "figure": {
      element = phrase(element, "label");
      const { factId } = element as Json;
      const fact = extractFacts(placeWords(edl).map(({ word }) => word)).find(({ id }) => id === factId);
      const isShare = fact?.unit === "percent" && fact.value >= 0 && fact.value <= 100;
      return { ...(element as Json), grid: isShare && (element as Json).grid === true };
    }
    case "list":
    case "contrast":
    case "steps":
    case "curve":
    case "icons":
    case "chat": {
      const usual = { list: { struck: false }, contrast: { line: null, rejected: false }, steps: {}, curve: {}, icons: {}, chat: {} }[element.kind];
      return {
        ...element,
        rows: (Array.isArray(element.rows) ? element.rows : []).map((row: unknown) => (isObject(row) ? findWords({ ...usual, ...row }, words) : row)),
      };
    }
    case "phrase":
      return phrase(element, "big");
    case "card":
      return phrase(element, "detail");
    case "clip": {
      const { search, named, labelWordIds, ...plainly } = phrase(element, "label") as Json;
      const rest = labelWordIds === null ? plainly : { ...plainly, labelWordIds };
      if (typeof rest.assetId === "string") return { ...rest, assetId: idOf(rest.assetId) };
      if (!newClipId) return rest;
      const footage = FootageSchema.safeParse({ assetId: newClipId(), search: clip(search, 80), named: named === true });
      if (!footage.success) return rest;
      wanted.footage.push(footage.data);
      return { ...rest, assetId: footage.data.assetId };
    }
    case "generated": {
      const { instead, shows, wordIds, version } = element;
      const other = tidyElement(instead, context, wanted);
      if (!isObject(other) || !(STAND_INS as readonly unknown[]).includes(other.kind)) return { kind: "generated", version, assetId: NO_FILM, wordIds, timing: "", instead: null };
      const isFull = graphics.length + wanted.graphics.length >= (place?.graphics ?? MAX_GENERATED);
      const graphic = newGraphicId && !isFull ? GraphicSchema.safeParse({ assetId: newGraphicId(), shows: clip(shows, 400) }).data : undefined;
      if (!graphic || !Array.isArray(wordIds) || wordIds.length === 0) return other;
      wanted.graphics.push(graphic);
      return { kind: "generated", version, assetId: graphic.assetId, wordIds: wordIds.slice(0, MAX_DRAWN_WORDS), timing: "", instead: other };
    }
    default:
      return element;
  }
}

/** Only so that the message is about what is really wrong. */
const NO_FILM = "00000000-0000-4000-8000-000000000000";
/** As many as the document allows. */
const MAX_DRAWN_WORDS = 16;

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
    // There are no sounds anymore. A model that still sends one means the reveal.
    const reveal: Json = { part: 0, ...value, sound: null };
    const element = elements[Number(reveal.element)];
    // A clip learns its size later. An element that cannot be read fails with its own message.
    const read = SceneElementSchema.safeParse(isObject(element) && element.kind === "clip" ? { ...element, treatment: "photo" } : element);
    const key = `${String(reveal.element)}.${String(reveal.part)}`;
    if (!isObject(element) || seen.has(key)) return [];
    if (read.success) {
      const part = Number(reveal.part);
      if (!(part < partsOf(read.data))) return [];
      if (read.data.kind === "evidence") {
        const { pictures } = read.data;
        if (part >= pictures.length && !pictures[part - pictures.length]?.mark) return [];
      }
    }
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

function tidyGroup(group: unknown, context: PlanContext, wanted: Wanted): unknown {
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
        ? { ...operation, scene: tidyScene(operation.scene, context, wanted) }
        : operation,
    ),
  };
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

/** Longer than this without the person, and it becomes a slide show. */
const MAX_UNSEEN_SECONDS: Partial<Record<Scene["layout"], number>> = { cover: 7, graphic: 12 };

/** Nobody can read a page that is gone sooner. A picture is seen at once. */
const LEAST_SECONDS = 1.5;
const SEEN_AT_ONCE: readonly SceneElement["kind"][] = ["asset", "paper_stack", "clip"];

/** More, and they are no longer giant. */
const MOST_GIANT_LETTERS = 14;
/** Longer, and it is a sentence. */
const MOST_CHAPTER_LETTERS = 40;

/** Rules for a scene that the reducer does not know. Null if it is fine. */
function sceneObjection(group: Pick<Group, "operations">, after: EdlV1): string | null {
  const heard = placeWords(after).map(({ word }) => word.id);
  const scene = sceneOf(group);
  if (!scene) return null;
  const uses = after.style?.uses;
  if (uses && !uses.layouts.includes(scene.layout)) {
    return `the style of this video has no layout "${scene.layout}". Use one of these: ${uses.layouts.join(", ")}`;
  }
  const foreign = scene.elements.flatMap((element) => [element, builtIn(element)]).find(({ kind }) => uses && !uses.graphics.includes(kind));
  if (foreign) return `the style of this video has no element "${foreign.kind}". Use one of these: ${uses!.graphics.join(", ")}`;
  for (const phrase of scene.elements.flatMap(phrasesOfElement)) {
    const first = heard.indexOf(phrase[0]!);
    if (phrase.some((id, index) => heard[first + index] !== id)) {
      return "words that are written together must follow each other, as the speaker says them";
    }
  }
  const giant = scene.elements.find((element) => element.kind === "giant");
  if (giant) {
    const letters = giant.wordIds.map((id) => plain(after.words.find((word) => word.id === id)?.text ?? "")).join(" ").length;
    if (letters > MOST_GIANT_LETTERS) return `giant words have at most ${MOST_GIANT_LETTERS} letters together, and these have ${letters}. Take the one word that counts, or use a takeaway`;
  }
  const chapter = scene.elements.find((element) => element.kind === "chapter");
  const title = chapter?.wordIds.map((id) => after.words.find((word) => word.id === id)?.text ?? "").join(" ") ?? "";
  if (title.length > MOST_CHAPTER_LETTERS) return `the title of a chapter has at most ${MOST_CHAPTER_LETTERS} letters, and this one has ${title.length}. Take only the words that name the part`;
  const status = sceneStatus(after).get(after.scenes?.find((one) => one.firstWordId === scene.firstWordId)?.id ?? "");
  if (!status?.active) return null;
  if (scene.elements.some(({ kind }) => kind === "generated") && status.endFrame - status.startFrame > MAX_GRAPHIC_FRAMES) {
    return `a generated graphic lasts at most ${MAX_GRAPHIC_FRAMES / FPS} seconds. End the scene earlier`;
  }
  const mustRead = scene.layout !== "speaker" && scene.elements.some(({ kind }) => !SEEN_AT_ONCE.includes(kind));
  if (mustRead && status.endFrame - status.startFrame < LEAST_SECONDS * FPS) {
    return `the scene is over in less than ${LEAST_SECONDS} seconds, which nobody can read. Let it cover more of the words around it, or leave the group out`;
  }
  const limit = MAX_UNSEEN_SECONDS[scene.layout];
  if (limit !== undefined && status.endFrame - status.startFrame > limit * FPS) {
    return `the speaker is out of sight for more than ${limit} seconds. End the scene earlier, or use another layout`;
  }
  return repetition(after, scene.firstWordId);
}

/* -------------------------------- Variety --------------------------------- */

/** Two of these in a row show two different things. */
const MAY_REPEAT: readonly SceneElement["kind"][] = ["clip", "evidence"];
const LIST_EVERY_SECONDS = 60;
const GIANT_EVERY_SECONDS = 15;
const CHAPTER_EVERY_SECONDS = 8;
/** A stretch as long as this should have this many kinds of graphics. */
const VARIED_SECONDS = 40;
const LEAST_KINDS = 4;

interface Shown {
  id: string;
  kinds: SceneElement["kind"][];
  /** What may be shown in place of a generated graphic. */
  spare: SceneElement["kind"][];
  startFrame: number;
}
/** The scenes that show a graphic, in the order of the video. A name on the speaker is none, and a takeaway next to a graphic only goes with it. */
function shownScenes(edl: EdlV1): Shown[] {
  const status = sceneStatus(edl);
  return (edl.scenes ?? []).flatMap(({ id, elements }) => {
    const state = status.get(id);
    const all = elements.map(({ kind }) => kind).filter((kind) => kind !== "card");
    const graphics = all.filter((kind) => kind !== "takeaway");
    const kinds = graphics.length > 0 ? graphics : all;
    return state?.active && kinds.length > 0 ? [{ id, kinds, spare: elements.flatMap((element) => (element.kind === "generated" ? [element.instead.kind] : [])), startFrame: state.startFrame }] : [];
  });
}

/**
 * Why a new scene repeats what is near it, or null. The rest of the video
 * counts too, so it does not matter in which order ideas come.
 */
export function repetition(edl: EdlV1, firstWordId: string): string | null {
  const shown = shownScenes(edl);
  const id = edl.scenes?.find((scene) => scene.firstWordId === firstWordId)?.id;
  const at = shown.findIndex((scene) => scene.id === id);
  const scene = shown[at];
  if (!scene) return null;
  const allOf = ({ kinds, spare }: Shown) => [...kinds, ...spare];
  const has = (index: number, kind: SceneElement["kind"]) => shown[index] !== undefined && allOf(shown[index]).includes(kind);
  for (const kind of new Set(allOf(scene))) {
    // Between two chapters there may be only the speaker. They have a distance of their own.
    if (kind === "chapter") continue;
    const [before, after] = [has(at - 1, kind), has(at + 1, kind)];
    const isThird = (before && after) || (before && has(at - 2, kind)) || (after && has(at + 2, kind));
    if (MAY_REPEAT.includes(kind) ? isThird : before || after) {
      return `the scene next to this one shows a "${kind}" too. Show these words with another kind of element, or leave the group out`;
    }
  }
  const isNear = (kind: SceneElement["kind"], seconds: number) =>
    allOf(scene).includes(kind) && shown.some((other) => other !== scene && allOf(other).includes(kind) && Math.abs(other.startFrame - scene.startFrame) < seconds * FPS);
  if (isNear("list", LIST_EVERY_SECONDS)) {
    return `there is another "list" less than a minute away. Use steps, icons or a contrast if that is what the words say, or leave the group out`;
  }
  if (isNear("chapter", CHAPTER_EVERY_SECONDS)) {
    return `another chapter begins less than ${CHAPTER_EVERY_SECONDS} seconds away. Parts this short are a list or steps, so show them together in one scene, or leave the group out`;
  }
  if (isNear("giant", GIANT_EVERY_SECONDS)) {
    return `there are other giant words less than ${GIANT_EVERY_SECONDS} seconds away, and they are only strong while they are rare. Use a kind that shows what the words mean, or leave the group out`;
  }
  return null;
}

/**
 * The scenes that should try another kind, if a long enough stretch has too
 * few. They may stay if the words allow nothing else.
 */
export function monotony(edl: EdlV1): { firstWordIds: string[]; kinds: string[] } | null {
  const shown = shownScenes(edl);
  const frames = placeWords(edl).at(-1)?.endFrame ?? 0;
  const kinds = [...new Set(shown.flatMap((scene) => scene.kinds))];
  const missing = LEAST_KINDS - kinds.length;
  if (frames < VARIED_SECONDS * FPS || shown.length < LEAST_KINDS || missing <= 0) return null;
  const seen = new Set<string>();
  // The first of each kind stays.
  const repeated = shown.filter((scene) => {
    const isNew = scene.kinds.some((kind) => !seen.has(kind));
    scene.kinds.forEach((kind) => seen.add(kind));
    // Chapters are alike on purpose.
    return !isNew && !scene.kinds.includes("chapter");
  });
  const ids = new Set(repeated.slice(0, missing).map(({ id }) => id));
  return { firstWordIds: (edl.scenes ?? []).flatMap(({ id, firstWordId }) => (ids.has(id) ? [firstWordId] : [])), kinds };
}

/** These move the whole picture, so two in a row make a viewer restless. */
const LIVELY: readonly (Transition | undefined)[] = ["slide", "zoom"];

/** Leaves the usual transition to every new scene that follows or comes before a lively one. The others stay as they are. */
function calmTransitions(added: readonly Group[], others: readonly Group[], { words }: Pick<EdlV1, "words">): Group[] {
  const at = new Map(words.map(({ id }, index) => [id, index]));
  const begins = (group: Group) => at.get(sceneOf(group)?.firstWordId ?? "") ?? -1;
  const inOrder = [...others, ...added].filter((group) => sceneOf(group)).sort((a, b) => begins(a) - begins(b));
  const calmed = new Set<Group>();
  const isLively = (group: Group | undefined) => group !== undefined && !calmed.has(group) && LIVELY.includes(sceneOf(group)?.transition);
  inOrder.forEach((group, index) => {
    if (!added.includes(group) || !isLively(group)) return;
    const next = inOrder[index + 1];
    if (isLively(inOrder[index - 1]) || (next && others.includes(next) && isLively(next))) calmed.add(group);
  });
  return added.map((group) => {
    if (!calmed.has(group)) return group;
    const operations = group.operations.map((operation): EdlOperation => {
      if (operation.op !== "add_scene") return operation;
      const { transition: _, ...scene } = operation.scene;
      return { ...operation, scene };
    });
    return { ...group, operations };
  });
}

/** A scene that shows just what is there without it. */
function isIdle({ kind, operations }: Pick<Group, "kind" | "operations">): boolean {
  const scene = sceneOf({ operations });
  if (kind !== "scene" || !scene || operations.length > 1) return false;
  return scene.layout === "speaker" && scene.framing.move === "hold" && scene.elements.length === 0 && scene.heading === null;
}

/** Handwriting makes figures hard to read, so they stay upright. Some styles have none at all. */
function uprightFigures(operations: readonly EdlOperation[], edl: EdlV1): EdlOperation[] {
  const figures = new Set(edl.words.filter(({ text }) => mentionsNumber(text)).map(({ id }) => id));
  return operations.flatMap((operation) => {
    if (operation.op !== "set_word_lettering" || operation.lettering !== "script") return [operation];
    if (edl.style?.uses.handwriting === false) return [];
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
  unknown_view: "There is no such shot.",
  unknown_style: "There is no such style.",
  user_choice: "The user chose this. Leave it.",
  zero_frames: "This would remove the whole video.",
};

/** The same for the messages of the schemas. */
const HINTS: Record<string, string> = {
  "this layout needs an element":
    "this layout needs an element. Add a takeaway of words that are said in this scene, or use the layout \"speaker\" with a movement",
  "Too small: expected array to have >=1 items": "nothing is left here. If this was emphasis, choose phrases of 1 to 4 words, not whole sentences",
  "Invalid input: expected object, received null": `"instead" must be one complete element of these kinds: ${STAND_INS.join(", ")}`,
  "Invalid UUID": "there is no such image. Use a takeaway instead, or leave the group out",
  "Invalid input: expected string, received undefined": "something required is missing here",
};

export interface PlanReading {
  /** Null if the answer has no usable form at all. */
  summary: string | null;
  /** The ideas that hold together, cuts first. */
  groups: Group[];
  /** The clips that these ideas need and that are not found yet. */
  footage: Footage[];
  /** The same for graphics that a model has to write. */
  graphics: Graphic[];
  /** One line for everything that was refused. */
  problems: string[];
  /** How many ideas were refused. */
  dropped: number;
  /** The positions of those, for a repair of only them. */
  refused: number[];
  /** The positions of ideas that work, but should try to be more varied. They stay if nothing better comes. */
  dull: number[];
}

export const ORDER: Record<GroupKind, number> = { cut: 0, captions: 1, scene: 2 };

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
    return { summary: null, groups: [], footage: [], graphics: [], problems: [problem], dropped: 0, refused: [], dull: [] };
  }

  const { summary, groups: raw } = answer.data;
  const wanted: Wanted = { footage: [], graphics: [] };
  const { footage, graphics } = wanted;
  const problems: string[] = [];
  const refused: number[] = [];
  const refuse = (position: number, reason: string) => {
    problems.push(`groups.${position}: ${reason}`);
    refused.push(position);
  };
  const read = raw.flatMap((value, index) => {
    const position = positions[index] ?? index;
    const parsed = GroupAnswerSchema.safeParse(tidyGroup(value, context, wanted));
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
    if (next.flatMap(({ operations }) => operations).length > MAX_ANSWER_OPERATIONS || countScenes(next) > MAX_ANSWER_SCENES) {
      refuse(position, `all groups together have at most ${MAX_ANSWER_OPERATIONS} operations and ${MAX_ANSWER_SCENES} scenes`);
      continue;
    }
    // A doubtful cut may contradict a scene. The user chooses between them.
    const sure = firstChoice(groups);
    const isDoubtful = group.needs.some((id) => !sure.has(id));
    const together = withNeeds(next, isDoubtful ? new Set() : sure, group.id);
    if (shownOf(next, footage).length + (context.footage?.length ?? 0) > (context.place?.clips ?? MAX_FOOTAGE)) {
      refuse(position, `there are at most ${context.place?.clips ?? MAX_FOOTAGE} clips from the library`);
      continue;
    }
    const { result } = applyGroups(context, { summary, groups: next, footage, graphics }, together);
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
  const added = calmTransitions(groups.slice(others.length), others, edl);
  const dull: number[] = [];
  // Only once, because an answer to this may say that the words allow nothing else.
  const applied = positions.length === 0 && others.length === 0 ? applyGroups(context, { summary, groups, footage, graphics }, firstChoice(groups)).result : null;
  const alike = applied?.ok ? monotony(applied.edl) : null;
  for (const { position, group } of alike ? read : []) {
    const firstWordId = sceneOf(group)?.firstWordId;
    if (firstWordId === undefined || !alike!.firstWordIds.includes(firstWordId) || !added.some(({ id }) => id === group.id)) continue;
    dull.push(position);
    problems.push(`groups.${position}: this works, but the video shows only ${alike!.kinds.join(", ")}. Show these words with a kind that is not among them, if one says it better`);
  }
  return { summary, groups: added, footage: shownOf(added, footage), graphics: shownOf(added, graphics), problems, dropped: refused.length, refused, dull };
}

/** Only the clips or graphics that these ideas still show. */
export function shownOf<T extends { assetId: string }>(groups: readonly Group[], wanted: readonly T[]): T[] {
  const shown = new Set(groups.flatMap((group) => sceneOf(group)?.elements ?? []).flatMap(assetIdsOf));
  return wanted.filter(({ assetId }) => shown.has(assetId));
}

/**
 * Reads corrections of the refused ideas and puts them next to the good ones.
 * A model may send its whole plan again instead. Then the better one counts.
 */
export function readCorrections(text: string, context: PlanContext, first: PlanReading, additions = 0): PlanReading {
  const whole = readPlan(text, context);
  if (whole.summary === null) return first;
  const count = whole.groups.length + whole.refused.length;
  if (count > first.refused.length + first.dull.length + additions) {
    // Its summary tends to be about the repair.
    return whole.groups.length >= first.groups.length ? { ...whole, summary: first.summary } : first;
  }
  const asked = [...first.refused, ...first.dull].sort((one, other) => one - other);
  const free = Math.max(-1, ...first.refused, ...first.groups.map(({ id }) => Number(id.slice(1)) - 1)) + 1;
  const positions = [...asked, ...Array.from({ length: additions }, (_, index) => free + index)];
  const isDull = ({ id }: Group) => first.dull.some((position) => id === `g${position + 1}`);
  const kept = first.groups.filter((group) => !isDull(group));
  const known = { footage: first.footage, graphics: shownOf(kept, first.graphics) };
  const { groups: corrected, problems, ...more } = readPlan(text, { ...context, ...known }, kept, positions);
  const footage = [...first.footage, ...more.footage];
  const graphics = [...first.graphics, ...more.graphics];
  const numberOf = ({ id }: Group) => Number(id.slice(1));
  const inOrder = (list: readonly Group[]) => [...list].sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || numberOf(a) - numberOf(b));
  const works = (list: readonly Group[]) => {
    // They were tried last, but are applied in this order.
    const { result } = applyGroups(context, { summary: first.summary ?? "", groups: [...list], footage, graphics }, firstChoice(list));
    // An old one may come back next to those that were made for its place.
    const isWithin = shownOf(list, graphics).length <= (context.place?.graphics ?? MAX_GENERATED);
    return isWithin && result.ok && (result.edl.scenes ?? []).every(({ firstWordId }) => repetition(result.edl, firstWordId) === null);
  };
  // An idea that was only dull comes back if nothing took its place. Two of
  // them may only work together, so the largest set that works counts.
  const waiting = first.groups.filter((group) => isDull(group) && !corrected.some(({ id }) => id === group.id));
  const sets = Array.from({ length: 2 ** waiting.length }, (_, bits) => waiting.filter((__, index) => bits & (1 << index)));
  const groups = sets
    .sort((one, other) => other.length - one.length)
    .map((back) => inOrder([...kept, ...corrected, ...back]))
    .find(works);
  if (!groups) return first;
  const isBack = (position: number) => groups.some(({ id }) => id === `g${position + 1}`);
  return { ...first, groups, footage: shownOf(groups, footage), graphics: shownOf(groups, graphics), problems, dropped: asked.filter((position) => !isBack(position)).length, dull: [] };
}

/**
 * Reads better versions of what a critic found weak. An idea without one
 * stays, unless the critic wants the speaker alone there.
 */
export function readBetter(text: string, context: PlanContext, first: PlanReading, { weak, missing }: Critique): PlanReading {
  const dull = weak.filter(({ remove }) => !remove).map(({ id }) => Number(id.slice(1)) - 1).sort((one, other) => one - other);
  const rough = parseJson(text);
  // Only groups are asked for, so many models leave the summary out.
  const answer = isObject(rough) ? JSON.stringify({ summary: "x", ...rough }) : text;
  const better = readCorrections(answer, context, { ...first, refused: [], dull }, missing.length);
  return { ...better, dropped: first.dropped };
}

/** Takes scenes out, as far as the rest still works without them. */
export function withoutWeak(context: PlanContext, reading: PlanReading, ids: readonly string[]): PlanReading {
  return ids.reduce((all, id) => {
    const groups = all.groups.filter((group) => group.id !== id).map((group) => ({ ...group, needs: group.needs.filter((need) => need !== id) }));
    const { result } = applyGroups(context, { summary: "x", groups, footage: all.footage, graphics: all.graphics }, firstChoice(groups));
    // Two scenes of one kind may now meet.
    const works = groups.length > 0 && result.ok && (result.edl.scenes ?? []).every(({ firstWordId }) => repetition(result.edl, firstWordId) === null);
    return works ? { ...all, groups, footage: shownOf(groups, all.footage), graphics: shownOf(groups, all.graphics) } : all;
  }, reading);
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

/** A page opens this long before the first thing on it, so that it has settled by then. */
const PAGE_LEAD_MS = 500;
/** What is left of a scene must still be long enough to read. */
const MIN_PAGE_MS = 2_500;

/**
 * A page that opens long before anything on it is said stands there empty, so
 * it opens later. Until then the speaker stays in the picture.
 */
export function openOnContent(scene: Json, words: readonly WordToken[]): Json {
  const at = (id: unknown) => words.findIndex((word) => word.id === id);
  const [first, last] = [at(scene.firstWordId), at(scene.lastWordId)];
  const reveals = (Array.isArray(scene.reveals) ? scene.reveals : []).filter(isObject);
  const shown = (Array.isArray(scene.elements) ? scene.elements : []).flatMap((value: unknown, index) => {
    const read = SceneElementSchema.safeParse(value);
    if (!read.success) return [first];
    const element = read.data;
    const rows = rowsOf(element);
    return Array.from({ length: Math.max(partsOf(element), 1) }, (_, part) => {
      const reveal = reveals.find((one) => one.element === index && one.part === part);
      if (reveal) return at(reveal.wordId);
      // Rows and phrases come with their words. Anything else is there from the start.
      return at(rows?.[part]?.[0] ?? (element.kind === "phrase" ? element.wordIds[0] : scene.firstWordId));
    });
  });
  const content = Math.min(...shown);
  if (first < 0 || last < first || shown.length === 0 || content <= first || content > last) return scene;
  const opens = Math.min(words[content]!.startMs - PAGE_LEAD_MS, words[last]!.endMs - MIN_PAGE_MS);
  const later = words.findIndex(({ startMs, deleted }, index) => index >= first && !deleted && startMs >= opens);
  const start = Math.min(later, content);
  if (later < 0 || start <= first) return scene;
  const { framing } = scene;
  const isBefore = isObject(framing) && framing.wordId !== null && at(framing.wordId) < start;
  return { ...scene, firstWordId: words[start]!.id, ...(isBefore ? { framing: { ...framing, wordId: words[start]!.id } } : {}) };
}
