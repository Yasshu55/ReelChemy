import { deriveKeepSegments } from "./compiler.ts";
import { extractFacts } from "./facts.ts";
import { FORMATS, formatOf } from "./format.ts";
import { initialCaptions, moveCaptions, ORIGINAL_STYLE, type Style } from "./style.ts";
import { sceneStatus } from "./scenes.ts";
import {
  type Analysis,
  assetIdsOf,
  type EdlOperation,
  EdlPatchResponseSchema,
  type EdlV1,
  EdlV1Schema,
  type Fact,
  type Scene,
  sceneFactIds,
  SceneSchema,
  sceneWordIds,
  type Silence,
  type UserField,
  type View,
  type WordToken,
} from "./schema.ts";
import { buildSchedule, FPS, placeWords } from "./timeline.ts";

/** A new scene must be long enough to be understood. */
const MIN_SCENE_FRAMES = FPS;

export type PatchErrorCode =
  /** The patch breaks the operation contract. */
  | "invalid_patch"
  /** The request ID is blank, so stable IDs cannot be made. */
  | "invalid_request"
  /** The analysis belongs to a different source. */
  | "analysis_mismatch"
  | "unknown_word"
  | "unknown_segment"
  | "unknown_overlay"
  | "unknown_scene"
  | "unknown_gap"
  /** No such shot, or nobody there to show. */
  | "unknown_view"
  | "unknown_style"
  /** The speaker does not give this figure, or no longer. */
  | "unknown_fact"
  /** The project has no such image that is ready. */
  | "unknown_asset"
  /** A scene that cannot be shown, or a claim its figures do not support. */
  | "invalid_scene"
  /** A proposal would undo a choice of the user. */
  | "user_choice"
  /** Only the user may do this. */
  | "not_allowed"
  /** The edit would leave nothing to play. */
  | "zero_frames"
  /** The result breaks an EDL rule, such as too many overlays. */
  | "invalid_result";

export interface PatchError {
  code: PatchErrorCode;
  /**
   * The failing operation, or null when no single one is at fault. In a partly
   * accepted proposal it is counted in the whole proposal.
   */
  operationIndex: number | null;
  /** The ID at fault, for logging. */
  reference: string | null;
  message: string;
}

/** What the server knows about a patch. Never taken from a request or a model. */
export interface PatchContext {
  /** Who chose this. The user's own choices are recorded and then protected. */
  requestedBy?: "user" | "director";
  /** The images of the project that are ready. Without a list there are none. */
  assetIds?: readonly string[];
  /** The music of the project that is ready. Without a list there is none. */
  musicIds?: readonly string[];
  /** The styles that can be chosen. Without a list there are none. */
  styles?: readonly Style[];
  /**
   * In a partly accepted proposal, the position of each operation in the whole
   * of it. Added items then get the same IDs whatever was skipped.
   */
  operationIndexes?: readonly number[];
}

export type ApplyPatchResult =
  | { ok: true; edl: EdlV1 }
  | { ok: false; error: PatchError };

class PatchRejection extends Error {
  readonly code: PatchErrorCode;
  readonly reference: string | null;
  /** Set when the fault shows only after all operations. */
  readonly operationIndex: number | null;

  constructor(
    code: PatchErrorCode,
    reference: string | null,
    message: string,
    operationIndex: number | null = null,
  ) {
    super(message);
    this.code = code;
    this.reference = reference;
    this.operationIndex = operationIndex;
  }
}

function unknownId(
  kind: "word" | "segment" | "overlay" | "scene" | "gap" | "fact" | "asset" | "view" | "style",
  id: string,
  operationIndex: number | null = null,
): PatchRejection {
  return new PatchRejection(`unknown_${kind}`, id, `unknown ${kind} id`, operationIndex);
}

/** Drops undefined fields, so they cannot overwrite a value or its default. */
function definedFields<T extends object>(patch: T) {
  return Object.fromEntries(
    Object.entries(patch).filter(([, value]) => value !== undefined),
  ) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

function requireWords(edl: EdlV1, ids: readonly string[]): Set<string> {
  const known = new Set(edl.words.map((word) => word.id));
  const missing = ids.find((id) => !known.has(id));
  if (missing !== undefined) throw unknownId("word", missing);
  return new Set(ids);
}

const USER_FIELDS: readonly UserField[] = ["text", "deleted", "emphasis", "lettering"];

/** Sets one field of some words, and respects or records who chose it. */
function setWords(
  edl: EdlV1,
  ids: readonly string[],
  field: UserField,
  change: Partial<Pick<WordToken, UserField>>,
  requestedBy: PatchContext["requestedBy"],
): EdlV1 {
  const chosen = requireWords(edl, ids);
  return {
    ...edl,
    words: edl.words.map((word) => {
      if (!chosen.has(word.id)) return word;
      if (requestedBy === "director" && word.userSet?.includes(field) && word[field] !== change[field]) {
        throw new PatchRejection("user_choice", word.id, `the user chose the ${field} of this word`);
      }
      const changed = { ...word, ...change };
      if (requestedBy !== "user") return changed;
      const userSet = USER_FIELDS.filter((name) => name === field || word.userSet?.includes(name));
      return { ...changed, userSet };
    }),
  };
}

/** Sets an optional list. An empty one is left out, as in a document that never had it. */
function withList<K extends "protectedGaps" | "facts" | "scenes">(
  edl: EdlV1,
  key: K,
  items: NonNullable<EdlV1[K]>,
): EdlV1 {
  const { [key]: _, ...rest } = edl;
  return (items.length === 0 ? rest : { ...rest, [key]: items }) as EdlV1;
}

/** The ID by which an operation names a silence of the analysis. */
export const gapId = ({ startMs, endMs }: Silence): string => `gap_${startMs}_${endMs}`;

/** Puts a scene in the order of the video. */
function putScene(edl: EdlV1, scene: Scene): EdlV1 {
  requireWords(edl, sceneWordIds(scene));
  const position = new Map(edl.words.map((word, index) => [word.id, index]));
  const startOf = ({ firstWordId }: Scene) => position.get(firstWordId) ?? 0;
  const others = (edl.scenes ?? []).filter(({ id }) => id !== scene.id);
  return withList(edl, "scenes", [...others, scene].sort((a, b) => startOf(a) - startOf(b)));
}

/** Proposals from before the sounds were removed still name some. No new scene gets one. */
const silent = (reveal: Scene["reveals"][number]) => ({ ...reveal, sound: null });

interface OperationContext {
  analysis: Analysis;
  requestedBy: PatchContext["requestedBy"];
  styles: readonly Style[];
  musicIds: readonly string[];
  newId: (kind: "overlay" | "scene") => string;
  /** The scene that an earlier operation added, or null if it was skipped. */
  addedScene: (reference: string) => string | null;
}

/** Returns a new EDL. Cuts are recomputed later, once for the whole patch. */
function applyOperation(
  edl: EdlV1,
  operation: EdlOperation,
  { analysis, requestedBy, styles, musicIds, newId, addedScene }: OperationContext,
): EdlV1 {
  switch (operation.op) {
    case "update_caption_style":
      return {
        ...edl,
        captionStyle: { ...edl.captionStyle, ...definedFields(operation.patch) },
      };

    case "set_word_emphasis": {
      const { wordIds, emphasis } = operation;
      return setWords(edl, wordIds, "emphasis", { emphasis }, requestedBy);
    }

    case "set_word_lettering": {
      const { wordIds, lettering } = operation;
      return setWords(edl, wordIds, "lettering", { lettering }, requestedBy);
    }

    case "update_word_text": {
      const { wordId, text } = operation;
      return setWords(edl, [wordId], "text", { text }, requestedBy);
    }

    case "toggle_words_deleted": {
      const { wordIds, deleted } = operation;
      return setWords(edl, wordIds, "deleted", { deleted }, requestedBy);
    }

    case "set_segment_deleted": {
      const { segmentId, deleted } = operation;
      const active = edl.keepSegments.find((keep) => keep.id === segmentId);
      const isCut = edl.manualCuts.some((cut) => cut.id === segmentId);
      if (!active && !isCut) throw unknownId("segment", segmentId);
      if (deleted) {
        return isCut || !active
          ? edl
          : { ...edl, manualCuts: [...edl.manualCuts, { ...active }] };
      }
      return {
        ...edl,
        manualCuts: edl.manualCuts.filter((cut) => cut.id !== segmentId),
      };
    }

    case "add_overlay":
      requireWords(edl, [operation.overlay.anchorWordId]);
      return {
        ...edl,
        overlays: [...edl.overlays, { ...operation.overlay, id: newId("overlay") }],
      };

    case "update_overlay": {
      const { id, patch } = operation;
      if (!edl.overlays.some((overlay) => overlay.id === id)) {
        throw unknownId("overlay", id);
      }
      if (patch.anchorWordId !== undefined) {
        requireWords(edl, [patch.anchorWordId]);
      }
      return {
        ...edl,
        overlays: edl.overlays.map((overlay) =>
          overlay.id === id ? { ...overlay, ...definedFields(patch) } : overlay,
        ),
      };
    }

    case "remove_overlay":
      if (!edl.overlays.some((overlay) => overlay.id === operation.id)) {
        throw unknownId("overlay", operation.id);
      }
      return {
        ...edl,
        overlays: edl.overlays.filter((overlay) => overlay.id !== operation.id),
      };

    case "set_silence_threshold":
      return { ...edl, silenceThresholdMs: operation.thresholdMs };

    case "set_gap_protected": {
      const id = operation.gapId;
      const silence = analysis.silences.find((item) => gapId(item) === id);
      if (!silence) throw unknownId("gap", id);
      const others = (edl.protectedGaps ?? []).filter((gap) => gap.id !== id);
      const gaps = operation.protected ? [...others, { id, ...silence }] : others;
      return withList(edl, "protectedGaps", gaps.sort((a, b) => a.startMs - b.startMs));
    }

    case "set_speaker_focus": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can say where the speaker is");
      }
      const { speakerFocus: _, ...rest } = edl;
      return operation.focus ? { ...rest, speakerFocus: operation.focus } : rest;
    }

    case "set_music": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can choose the music");
      }
      const { music: _, ...rest } = edl;
      if (!operation.music) return rest;
      const { assetId } = operation.music;
      // The piece that plays already may stay, so its volume can always be changed.
      if (!musicIds.includes(assetId) && edl.music?.assetId !== assetId) throw unknownId("asset", assetId);
      return { ...rest, music: operation.music };
    }

    case "update_music": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can choose the music");
      }
      if (!edl.music) throw new PatchRejection("unknown_asset", null, "the video has no music");
      return { ...edl, music: { ...edl.music, ...definedFields(operation.patch) } };
    }

    case "set_credits": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can show the credits");
      }
      const { showCredits: _, ...rest } = edl;
      return operation.show ? { ...rest, showCredits: true } : rest;
    }

    case "set_format": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can choose the format");
      }
      const { format } = operation;
      const style = edl.style ?? ORIGINAL_STYLE;
      return {
        ...edl,
        meta: { ...edl.meta, ...FORMATS[format] },
        captionStyle: moveCaptions(edl.captionStyle, initialCaptions(style, formatOf(edl.meta)), initialCaptions(style, format)),
      };
    }

    case "set_style": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can choose the style");
      }
      const style = styles.find(({ id }) => id === operation.styleId);
      if (!style) throw unknownId("style", operation.styleId);
      const format = formatOf(edl.meta);
      const { preset, textColor, highlightColor, uppercase, ...place } = initialCaptions(style, format);
      // A style decides how captions look. A size or place that the user set stays.
      const moved = moveCaptions(edl.captionStyle, initialCaptions(edl.style ?? ORIGINAL_STYLE, format), place);
      return { ...edl, style, captionStyle: { ...moved, preset, textColor, highlightColor, uppercase } };
    }

    case "set_view": {
      if (requestedBy === "director") {
        throw new PatchRejection("not_allowed", null, "only the user can choose who is shown");
      }
      const { viewIds, show } = operation;
      const chosen = new Set(viewIds);
      const views = edl.views ?? [];
      const fits = ({ faces }: View) => typeof show !== "number" || show < faces.length;
      const missing = viewIds.find((id) => !views.some((view) => view.id === id && fits(view)));
      if (missing !== undefined) throw unknownId("view", missing);
      return { ...edl, views: views.map((view) => (chosen.has(view.id) ? { ...view, show } : view)) };
    }

    case "add_scene": {
      const { returnsTo, reveals } = operation.scene;
      return putScene(edl, {
        ...operation.scene,
        reveals: reveals.map(silent),
        id: newId("scene"),
        returnsTo: returnsTo?.startsWith("op:") ? addedScene(returnsTo) : returnsTo,
      });
    }

    case "update_scene": {
      const before = edl.scenes?.find((scene) => scene.id === operation.id);
      if (!before) throw unknownId("scene", operation.id);
      const { reveals, transition, ...patch } = definedFields(operation.patch);
      const { transition: usual, ...rest } = before;
      // Null leaves the field out, as in a scene that never had one.
      const begins = transition === undefined ? usual : transition;
      const after = SceneSchema.safeParse({ ...rest, ...patch, ...(reveals ? { reveals: reveals.map(silent) } : {}), ...(begins ? { transition: begins } : {}) });
      if (!after.success) {
        const issue = after.error.issues[0];
        throw new PatchRejection("invalid_scene", before.id, `${issue?.path.join(".")}: ${issue?.message}`);
      }
      return putScene(edl, after.data);
    }

    case "remove_scene": {
      const { id } = operation;
      if (!edl.scenes?.some((scene) => scene.id === id)) throw unknownId("scene", id);
      const others = edl.scenes.filter((scene) => scene.id !== id);
      return withList(
        edl,
        "scenes",
        others.map((scene) => (scene.returnsTo === id ? { ...scene, returnsTo: null } : scene)),
      );
    }
  }
}

/**
 * Copies the figures that the scenes use into the document. A scene that the
 * patch changed gets them as they are said now. The others keep theirs, unless
 * they share one. `sceneStatus` then says whether they still hold.
 */
function storeFacts(edl: EdlV1, changed: ReadonlyMap<string, number>): EdlV1 {
  const spoken = new Map(extractFacts(placeWords(edl).map(({ word }) => word)).map((fact) => [fact.id, fact]));
  const facts = new Map(edl.facts?.map((fact) => [fact.id, fact]));
  const used = new Set<string>();
  for (const scene of edl.scenes ?? []) {
    for (const id of sceneFactIds(scene)) {
      used.add(id);
      const operationIndex = changed.get(scene.id);
      if (operationIndex === undefined) continue;
      const fact = spoken.get(id);
      if (!fact) throw unknownId("fact", id, operationIndex);
      facts.set(id, fact);
    }
  }
  const position = new Map(edl.words.map((word, index) => [word.id, index]));
  const startOf = ({ wordIds }: Fact) => position.get(wordIds[0] ?? "") ?? 0;
  const kept = [...facts.values()].filter(({ id }) => used.has(id));
  return withList(edl, "facts", kept.sort((a, b) => startOf(a) - startOf(b)));
}

/** Refuses a new or changed scene that could not be shown as it is. */
function requireScene(edl: EdlV1, id: string, assetIds: readonly string[], operationIndex: number): void {
  const scene = edl.scenes?.find((item) => item.id === id);
  if (!scene) return;
  for (const element of scene.elements) {
    const missing = assetIdsOf(element).find((assetId) => !assetIds.includes(assetId));
    if (missing !== undefined) throw unknownId("asset", missing, operationIndex);
  }
  const status = sceneStatus({ ...edl, scenes: [scene] }).get(id);
  const refuse = (message: string) => new PatchRejection("invalid_scene", id, message, operationIndex);
  if (!status?.active) throw refuse(`the scene does not hold: ${status?.reason}`);
  if (status.endFrame - status.startFrame < MIN_SCENE_FRAMES) {
    throw refuse(`the scene is shorter than ${MIN_SCENE_FRAMES} frames`);
  }
}

/** A word the user kept or restored must also survive a cut of its segment. */
function findLostWord(before: EdlV1, after: EdlV1): string | null {
  const heard = new Set(placeWords(after).map(({ word }) => word.id));
  const lost = placeWords(before).find(({ word }) => word.userSet?.includes("deleted") && !heard.has(word.id));
  return lost?.word.id ?? null;
}

const CUT_OPERATIONS: ReadonlySet<EdlOperation["op"]> = new Set([
  "toggle_words_deleted",
  "set_segment_deleted",
  "set_silence_threshold",
  "set_gap_protected",
]);

const SCENE_OPERATIONS: ReadonlySet<EdlOperation["op"]> = new Set([
  "add_scene",
  "update_scene",
  "remove_scene",
]);

function reject(
  code: PatchErrorCode,
  message: string,
  operationIndex: number | null = null,
  reference: string | null = null,
): ApplyPatchResult {
  return { ok: false, error: { code, operationIndex, reference, message } };
}

/**
 * Applies a whole patch or none of it. Never changes its inputs. `patch` is
 * untrusted and validated here.
 *
 * `requestId` comes from the request, never from the model. Added items get
 * IDs from it and their operation index, so a retry gives the same IDs.
 *
 * `context` comes from the server. Without it nobody's choices are recorded.
 */
export function applyPatch(
  edl: EdlV1,
  patch: unknown,
  analysis: Analysis,
  requestId: string,
  { requestedBy, assetIds = [], musicIds = [], styles = [], operationIndexes }: PatchContext = {},
): ApplyPatchResult {
  if (requestId.trim() === "") {
    return reject("invalid_request", "request id is blank");
  }
  if (analysis.sourceDurationMs !== edl.meta.sourceDurationMs) {
    return reject("analysis_mismatch", "analysis is for a different source");
  }
  const indexOf = (position: number) => operationIndexes?.[position] ?? position;
  const parsed = EdlPatchResponseSchema.safeParse(patch);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const index = issue?.path[0] === "operations" ? issue.path[1] : undefined;
    return reject(
      "invalid_patch",
      `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}`,
      typeof index === "number" ? indexOf(index) : null,
    );
  }

  const { operations } = parsed.data;
  if (
    operationIndexes &&
    (operationIndexes.length !== operations.length ||
      operationIndexes.some((index, i) => !Number.isInteger(index) || index <= (operationIndexes[i - 1] ?? -1)))
  ) {
    return reject("invalid_request", "operation indexes do not fit the patch");
  }

  let next = edl;
  /** Scenes that the patch added or changed, with the operation that did. */
  const changedScenes = new Map<string, number>();
  const newId = (kind: string, index: number) => `${kind}_${requestId}_${index}`;
  for (const [position, operation] of operations.entries()) {
    const index = indexOf(position);
    const addedScene = (reference: string): string | null => {
      const target = /^op:\d+$/.test(reference) ? Number(reference.slice(3)) : Infinity;
      const earlier = operations.findIndex((_, i) => indexOf(i) === target);
      const wasSkipped = operationIndexes !== undefined && earlier < 0;
      if (target >= index || (!wasSkipped && operations[earlier]?.op !== "add_scene")) {
        throw unknownId("scene", reference);
      }
      return wasSkipped ? null : newId("scene", target);
    };
    try {
      next = applyOperation(next, operation, {
        analysis,
        requestedBy,
        styles,
        musicIds,
        newId: (kind) => newId(kind, index),
        addedScene,
      });
    } catch (error) {
      if (!(error instanceof PatchRejection)) throw error;
      return reject(error.code, error.message, index, error.reference);
    }
    if (operation.op === "add_scene") changedScenes.set(newId("scene", index), index);
    if (operation.op === "update_scene") changedScenes.set(operation.id, index);
    if (operation.op === "remove_scene") changedScenes.delete(operation.id);
  }

  // Style, text and overlay edits cannot move a cut, so they leave the keeps
  // exactly as they are.
  if (operations.some((operation) => CUT_OPERATIONS.has(operation.op))) {
    next = {
      ...next,
      keepSegments: deriveKeepSegments({
        words: next.words,
        silences: analysis.silences,
        sourceDurationMs: analysis.sourceDurationMs,
        silenceThresholdMs: next.silenceThresholdMs,
        paddingMs: next.paddingMs,
        manualCuts: next.manualCuts,
        protectedGaps: next.protectedGaps,
      }),
    };
  }
  if (buildSchedule(next.keepSegments).durationInFrames === 0) {
    return reject("zero_frames", "the edit would remove the whole video");
  }
  if (requestedBy === "director") {
    const lost = findLostWord(edl, next);
    if (lost !== null) return reject("user_choice", "the user kept this word", null, lost);
  }

  // Scenes are checked against the cuts of the whole patch.
  try {
    if (operations.some(({ op }) => SCENE_OPERATIONS.has(op))) next = storeFacts(next, changedScenes);
    const result = EdlV1Schema.safeParse(next);
    if (!result.success) {
      const issue = result.error.issues[0];
      const [list, position] = issue?.path ?? [];
      const scene = list === "scenes" && typeof position === "number" ? next.scenes?.[position] : undefined;
      return reject(
        list === "scenes" ? "invalid_scene" : "invalid_result",
        `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}`,
        changedScenes.get(scene?.id ?? "") ?? null,
        scene?.id ?? null,
      );
    }
    for (const [id, index] of changedScenes) requireScene(result.data, id, assetIds, index);
    return { ok: true, edl: result.data };
  } catch (error) {
    if (!(error instanceof PatchRejection)) throw error;
    return reject(error.code, error.message, error.operationIndex, error.reference);
  }
}
