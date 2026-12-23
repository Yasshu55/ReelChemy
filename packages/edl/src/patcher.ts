import { deriveKeepSegments } from "./compiler.ts";
import {
  type Analysis,
  type EdlOperation,
  EdlPatchResponseSchema,
  type EdlV1,
  EdlV1Schema,
} from "./schema.ts";
import { buildSchedule } from "./timeline.ts";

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
  | "unknown_sfx"
  /** The edit would leave nothing to play. */
  | "zero_frames"
  /** The result breaks an EDL rule, such as too many overlays. */
  | "invalid_result";

export interface PatchError {
  code: PatchErrorCode;
  /** The failing operation, or null when no single one is at fault. */
  operationIndex: number | null;
  /** The unknown ID, for logging. */
  reference: string | null;
  message: string;
}

export type ApplyPatchResult =
  | { ok: true; edl: EdlV1 }
  | { ok: false; error: PatchError };

class PatchRejection extends Error {
  readonly code: PatchErrorCode;
  readonly reference: string | null;

  constructor(code: PatchErrorCode, reference: string | null, message: string) {
    super(message);
    this.code = code;
    this.reference = reference;
  }
}

function unknownId(
  kind: "word" | "segment" | "overlay" | "sfx",
  id: string,
): PatchRejection {
  return new PatchRejection(`unknown_${kind}`, id, `unknown ${kind} id`);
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

/** Returns a new EDL. Cuts are recomputed later, once for the whole patch. */
function applyOperation(
  edl: EdlV1,
  operation: EdlOperation,
  newId: string,
): EdlV1 {
  switch (operation.op) {
    case "update_caption_style":
      return {
        ...edl,
        captionStyle: { ...edl.captionStyle, ...definedFields(operation.patch) },
      };

    case "set_word_emphasis": {
      const ids = requireWords(edl, operation.wordIds);
      return {
        ...edl,
        words: edl.words.map((word) =>
          ids.has(word.id) ? { ...word, emphasis: operation.emphasis } : word,
        ),
      };
    }

    case "update_word_text": {
      const ids = requireWords(edl, [operation.wordId]);
      return {
        ...edl,
        words: edl.words.map((word) =>
          ids.has(word.id) ? { ...word, text: operation.text } : word,
        ),
      };
    }

    case "toggle_words_deleted": {
      const ids = requireWords(edl, operation.wordIds);
      return {
        ...edl,
        words: edl.words.map((word) =>
          ids.has(word.id) ? { ...word, deleted: operation.deleted } : word,
        ),
      };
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
        overlays: [...edl.overlays, { ...operation.overlay, id: newId }],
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

    case "add_sfx":
      requireWords(edl, [operation.sfx.anchorWordId]);
      return { ...edl, sfx: [...edl.sfx, { ...operation.sfx, id: newId }] };

    case "remove_sfx":
      if (!edl.sfx.some((cue) => cue.id === operation.id)) {
        throw unknownId("sfx", operation.id);
      }
      return { ...edl, sfx: edl.sfx.filter((cue) => cue.id !== operation.id) };

    case "set_silence_threshold":
      return { ...edl, silenceThresholdMs: operation.thresholdMs };
  }
}

const CUT_OPERATIONS: ReadonlySet<EdlOperation["op"]> = new Set([
  "toggle_words_deleted",
  "set_segment_deleted",
  "set_silence_threshold",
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
 */
export function applyPatch(
  edl: EdlV1,
  patch: unknown,
  analysis: Analysis,
  requestId: string,
): ApplyPatchResult {
  if (requestId.trim() === "") {
    return reject("invalid_request", "request id is blank");
  }
  if (analysis.sourceDurationMs !== edl.meta.sourceDurationMs) {
    return reject("analysis_mismatch", "analysis is for a different source");
  }
  const parsed = EdlPatchResponseSchema.safeParse(patch);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const index = issue?.path[0] === "operations" ? issue.path[1] : undefined;
    return reject(
      "invalid_patch",
      `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}`,
      typeof index === "number" ? index : null,
    );
  }

  const { operations } = parsed.data;
  let next = edl;
  for (const [index, operation] of operations.entries()) {
    const kind = operation.op === "add_sfx" ? "sfx" : "overlay";
    try {
      next = applyOperation(next, operation, `${kind}_${requestId}_${index}`);
    } catch (error) {
      if (!(error instanceof PatchRejection)) throw error;
      return reject(error.code, error.message, index, error.reference);
    }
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
      }),
    };
  }
  if (buildSchedule(next.keepSegments).durationInFrames === 0) {
    return reject("zero_frames", "the edit would remove the whole video");
  }

  const result = EdlV1Schema.safeParse(next);
  if (!result.success) {
    const issue = result.error.issues[0];
    return reject(
      "invalid_result",
      `${issue?.path.join(".") ?? ""}: ${issue?.message ?? "invalid"}`,
    );
  }
  return { ok: true, edl: result.data };
}
