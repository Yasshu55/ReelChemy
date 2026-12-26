import { describe, expect, it } from "vitest";
import {
  type Analysis,
  applyPatch,
  compileInitialEdl,
  type EdlV1,
  type TranscriptWord,
} from "../src/index.ts";

const word = (
  id: string,
  startMs: number,
  endMs: number,
  isFiller = false,
): TranscriptWord => ({
  id,
  text: id,
  startMs,
  endMs,
  confidence: 0.9,
  isFiller,
  timing: "measured",
});

/** Fails the test if the reducer writes to anything it was given. */
function deepFreeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

// hello [0,500) · silence · um [900,1050) · silence · world [1500,2000)
// · 300 ms silence · again [2300,3000)
const analysis: Analysis = deepFreeze({
  sourceDurationMs: 3_000,
  silences: [
    { startMs: 500, endMs: 900 },
    { startMs: 1_050, endMs: 1_500 },
    { startMs: 2_000, endMs: 2_300 },
  ],
});
const initial: EdlV1 = deepFreeze(
  compileInitialEdl(
    [
      word("hello", 0, 500),
      word("um", 900, 1_050, true),
      word("world", 1_500, 2_000),
      word("again", 2_300, 3_000),
    ],
    analysis,
  ),
);

const run = (edl: EdlV1, operations: unknown[], requestId = "req") =>
  applyPatch(
    edl,
    deepFreeze({ summary: "Edit", operations }),
    analysis,
    requestId,
  );
function apply(edl: EdlV1, ...operations: unknown[]): EdlV1 {
  const result = run(edl, operations);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return deepFreeze(result.edl);
}
function failure(edl: EdlV1, ...operations: unknown[]) {
  const result = run(edl, operations);
  if (result.ok) throw new Error("expected the patch to be rejected");
  const { code, operationIndex, reference } = result.error;
  return [code, operationIndex, reference];
}
const bounds = (edl: EdlV1) =>
  edl.keepSegments.map((keep) => [keep.startMs, keep.endMs]);
const overlay = { text: "Title", anchorWordId: "world" };

it("starts from the expected keeps", () => {
  expect(bounds(initial)).toEqual([
    [0, 560],
    [1_440, 2_060],
    [2_240, 3_000],
  ]);
});

describe("operations", () => {
  it("update_caption_style changes only the given fields", () => {
    const styled = apply(initial, {
      op: "update_caption_style",
      patch: { preset: "minimal-clean", fontSize: 80 },
    });
    const recolored = apply(styled, {
      op: "update_caption_style",
      patch: { textColor: "#00FF00", preset: undefined },
    });
    expect(recolored).toEqual({
      ...styled,
      captionStyle: { ...styled.captionStyle, textColor: "#00FF00" },
    });
    expect(recolored.captionStyle.preset).toBe("minimal-clean");
  });

  it("set_format turns the picture and moves captions that nobody placed", () => {
    const wide = apply(initial, { op: "set_format", format: "horizontal" });
    expect(wide).toEqual({
      ...initial,
      meta: { ...initial.meta, width: 1920, height: 1080 },
      captionStyle: { ...initial.captionStyle, positionY: 85, fontSize: 60, wordsPerLine: 5 },
    });
    expect(apply(wide, { op: "set_format", format: "vertical" })).toEqual(initial);
    expect(apply(initial, { op: "set_format", format: "vertical" })).toEqual(initial);
    const placed = apply(initial, { op: "update_caption_style", patch: { positionY: 40 } }, { op: "set_format", format: "horizontal" });
    expect(placed.captionStyle).toMatchObject({ positionY: 40, fontSize: 60 });
  });

  it("set_format is the user's choice alone", () => {
    const patch = { summary: "x", operations: [{ op: "set_format" as const, format: "horizontal" as const }] };
    expect(applyPatch(initial, patch, analysis, "r", { requestedBy: "director" })).toMatchObject({ ok: false, error: { code: "not_allowed" } });
  });

  it("set_credits is off without the field, and the user's choice alone", () => {
    const shown = apply(initial, { op: "set_credits", show: true });
    expect(shown).toEqual({ ...initial, showCredits: true });
    expect(apply(shown, { op: "set_credits", show: false })).toEqual(initial);
    const patch = { summary: "x", operations: [{ op: "set_credits" as const, show: true }] };
    expect(applyPatch(initial, patch, analysis, "r", { requestedBy: "director" })).toMatchObject({ ok: false, error: { code: "not_allowed" } });
  });

  it("set_word_emphasis changes only the listed words", () => {
    const edl = apply(initial, {
      op: "set_word_emphasis",
      wordIds: ["world", "again"],
      emphasis: "accent",
    });
    expect(initial.words.map((w) => w.emphasis)).toEqual(["none", "none", "hook", "none"]);
    expect(edl.words.map((w) => w.emphasis)).toEqual([
      "none",
      "none",
      "accent",
      "accent",
    ]);
  });

  it("update_word_text keeps the word's id and times", () => {
    const edl = apply(initial, {
      op: "update_word_text",
      wordId: "world",
      text: " World! ",
    });
    expect(edl.words[2]).toEqual({ ...initial.words[2], text: "World!" });
    expect(edl.keepSegments).toEqual(initial.keepSegments);
  });

  it("toggle_words_deleted cuts and restores words", () => {
    const cut = apply(initial, {
      op: "toggle_words_deleted",
      wordIds: ["world"],
      deleted: true,
    });
    expect(bounds(cut)).toEqual([
      [0, 560],
      [2_240, 3_000],
    ]);
    const restored = apply(cut, {
      op: "toggle_words_deleted",
      wordIds: ["world"],
      deleted: false,
    });
    expect(restored).toEqual(initial);
  });

  it("toggle_words_deleted restores an automatically removed filler", () => {
    const edl = apply(initial, {
      op: "toggle_words_deleted",
      wordIds: ["um"],
      deleted: false,
    });
    expect(bounds(edl).slice(0, 2)).toEqual([
      [0, 560],
      [840, 1_110],
    ]);
  });

  it("set_segment_deleted copies the active segment and restores it", () => {
    const cut = apply(initial, {
      op: "set_segment_deleted",
      segmentId: "seg_1440_2060",
      deleted: true,
    });
    expect(cut.manualCuts).toEqual([
      { id: "seg_1440_2060", startMs: 1_440, endMs: 2_060 },
    ]);
    expect(bounds(cut)).toEqual([
      [0, 560],
      [2_240, 3_000],
    ]);
    const restored = apply(cut, {
      op: "set_segment_deleted",
      segmentId: "seg_1440_2060",
      deleted: false,
    });
    expect(restored).toEqual(initial);
  });

  it("set_segment_deleted has no effect when already in that state", () => {
    const op = { op: "set_segment_deleted", segmentId: "seg_0_560" };
    expect(apply(initial, { ...op, deleted: false })).toEqual(initial);
    const cut = apply(initial, { ...op, deleted: true });
    expect(apply(cut, { ...op, deleted: true })).toEqual(cut);
  });

  it("adds, updates and removes an overlay", () => {
    const added = apply(initial, { op: "add_overlay", overlay });
    expect(added.overlays).toEqual([
      {
        id: "overlay_req_0",
        text: "Title",
        anchorWordId: "world",
        durationMs: 2_200,
        position: "top",
        scale: 1,
      },
    ]);
    const updated = apply(added, {
      op: "update_overlay",
      id: "overlay_req_0",
      patch: { anchorWordId: "again", scale: 1.5 },
    });
    expect(updated.overlays).toEqual([
      { ...added.overlays[0], anchorWordId: "again", scale: 1.5 },
    ]);
    expect(
      apply(updated, { op: "remove_overlay", id: "overlay_req_0" }),
    ).toEqual(initial);
  });

  it("leaves the sounds of an old document as they are, and adds none", () => {
    const old: EdlV1 = { ...initial, sfx: [{ id: "sfx_1", type: "ding", anchorWordId: "um", volume: 0.6 }] };
    expect(apply(old, { op: "update_word_text", wordId: "hello", text: "x" }).sfx).toEqual(old.sfx);
    expect(failure(old, { op: "add_sfx", sfx: { type: "ding", anchorWordId: "um" } })).toEqual(["invalid_patch", 0, null]);
  });

  it("set_silence_threshold recomputes from the stored silences", () => {
    const raised = apply(initial, {
      op: "set_silence_threshold",
      thresholdMs: 301,
    });
    expect(bounds(raised)).toEqual([
      [0, 560],
      [1_440, 3_000],
    ]);
    expect(
      apply(raised, { op: "set_silence_threshold", thresholdMs: 150 }),
    ).toEqual(initial);
  });

  it("applies in order and gives added items stable ids", () => {
    const operations = [
      { op: "update_word_text", wordId: "hello", text: "first" },
      { op: "update_word_text", wordId: "hello", text: "second" },
      { op: "add_overlay", overlay },
      { op: "add_overlay", overlay },
    ];
    const edl = apply(initial, ...operations);
    expect(edl.words[0]?.text).toBe("second");
    expect(edl.overlays.map((o) => o.id)).toEqual([
      "overlay_req_2",
      "overlay_req_3",
    ]);
    expect(apply(initial, ...operations)).toEqual(edl);
  });
});

describe("unknown references reject the whole patch", () => {
  const good = { op: "update_word_text", wordId: "hello", text: "changed" };
  const withOverlay = apply(initial, { op: "add_overlay", overlay });

  it.each([
    [
      "word in emphasis",
      { op: "set_word_emphasis", wordIds: ["hello", "no"], emphasis: "accent" },
      "unknown_word",
    ],
    [
      "word in text",
      { op: "update_word_text", wordId: "no", text: "x" },
      "unknown_word",
    ],
    [
      "word in delete",
      { op: "toggle_words_deleted", wordIds: ["no"], deleted: true },
      "unknown_word",
    ],
    [
      "segment to cut",
      { op: "set_segment_deleted", segmentId: "no", deleted: true },
      "unknown_segment",
    ],
    [
      "segment to restore",
      { op: "set_segment_deleted", segmentId: "no", deleted: false },
      "unknown_segment",
    ],
    [
      "anchor in a new overlay",
      { op: "add_overlay", overlay: { ...overlay, anchorWordId: "no" } },
      "unknown_word",
    ],
    [
      "anchor in an overlay update",
      {
        op: "update_overlay",
        id: "overlay_req_0",
        patch: { scale: 1.2, anchorWordId: "no" },
      },
      "unknown_word",
    ],
    [
      "overlay to update",
      { op: "update_overlay", id: "no", patch: { scale: 1.2 } },
      "unknown_overlay",
    ],
    ["overlay to remove", { op: "remove_overlay", id: "no" }, "unknown_overlay"],
  ])("%s", (_name, bad, code) => {
    const before = JSON.stringify(withOverlay);
    expect(failure(withOverlay, good, bad, good)).toEqual([code, 1, "no"]);
    expect(JSON.stringify(withOverlay)).toBe(before);
  });
});

describe("other rejections", () => {
  it("rejects a malformed patch and names the operation", () => {
    const good = { op: "remove_overlay", id: "x" };
    const timed = { op: "remove_overlay", id: "x", startMs: 5 };
    expect(failure(initial, good, timed)).toEqual(["invalid_patch", 1, null]);
    expect(failure(initial)).toEqual(["invalid_patch", null, null]);
    for (const patch of [null, "cut the intro", initial]) {
      const result = applyPatch(initial, patch, analysis, "req");
      expect(result).toMatchObject({ ok: false, error: { code: "invalid_patch" } });
    }
  });

  it("rejects deleting every word and every segment", () => {
    expect(
      failure(
        initial,
        ...initial.keepSegments.map((keep) => ({
          op: "set_segment_deleted",
          segmentId: keep.id,
          deleted: true,
        })),
      ),
    ).toEqual(["zero_frames", null, null]);
    expect(
      failure(initial, {
        op: "toggle_words_deleted",
        wordIds: ["hello", "world", "again"],
        deleted: true,
      }),
    ).toEqual(["zero_frames", null, null]);
  });

  it("rejects a result over the overlay limit", () => {
    const nine = Array.from({ length: 9 }, () => ({ op: "add_overlay", overlay }));
    expect(failure(initial, ...nine)).toEqual(["invalid_result", null, null]);
    expect(apply(initial, ...nine.slice(1)).overlays).toHaveLength(8);
  });

  it("rejects a replay that would repeat an id", () => {
    const added = apply(initial, { op: "add_overlay", overlay });
    expect(failure(added, { op: "add_overlay", overlay })).toEqual([
      "invalid_result",
      null,
      null,
    ]);
  });

  it("rejects a blank request id and analysis for another source", () => {
    const operations = [{ op: "add_overlay", overlay }];
    expect(run(initial, operations, " ")).toMatchObject({
      error: { code: "invalid_request" },
    });
    expect(
      applyPatch(
        initial,
        { summary: "Edit", operations },
        { ...analysis, sourceDurationMs: 2_999 },
        "req",
      ),
    ).toMatchObject({ error: { code: "analysis_mismatch" } });
  });
});

describe("manual edits survive recomputes", () => {
  const edited = apply(
    initial,
    { op: "set_segment_deleted", segmentId: "seg_1440_2060", deleted: true },
    { op: "toggle_words_deleted", wordIds: ["um"], deleted: false },
    { op: "update_word_text", wordId: "again", text: "Again" },
    { op: "add_overlay", overlay },
  );

  it("keeps cuts, restored words, text and overlays on a new threshold", () => {
    const raised = apply(edited, {
      op: "set_silence_threshold",
      thresholdMs: 1_500,
    });
    // No silence qualifies now, so only the manual cut remains.
    expect(bounds(raised)).toEqual([
      [0, 1_440],
      [2_060, 3_000],
    ]);
    expect(raised.words).toEqual(edited.words);
    expect(raised.overlays).toEqual(edited.overlays);
    expect(raised.manualCuts).toEqual(edited.manualCuts);
    expect(
      apply(raised, { op: "set_silence_threshold", thresholdMs: 150 }),
    ).toEqual(edited);
  });

  it("restores a cut by its original id after the segments change", () => {
    const raised = apply(edited, {
      op: "set_silence_threshold",
      thresholdMs: 1_500,
    });
    expect(raised.keepSegments.map((k) => k.id)).not.toContain("seg_1440_2060");
    const restored = apply(raised, {
      op: "set_segment_deleted",
      segmentId: "seg_1440_2060",
      deleted: false,
    });
    expect(restored.manualCuts).toEqual([]);
    expect(bounds(restored)).toEqual([[0, 3_000]]);
  });
});

describe("clips kept whole because cutting would erase them", () => {
  const silent: Analysis = {
    sourceDurationMs: 2_000,
    silences: [{ startMs: 0, endMs: 2_000 }],
  };
  const patch = (edl: EdlV1, evidence: Analysis, operation: unknown) => {
    const result = applyPatch(
      edl,
      { summary: "Edit", operations: [operation] },
      evidence,
      "req",
    );
    return result.ok ? bounds(result.edl) : result.error.code;
  };

  it("lets an all-silent clip be styled and re-thresholded", () => {
    const edl = compileInitialEdl([], silent);
    const threshold = { op: "set_silence_threshold", thresholdMs: 400 };
    const style = { op: "update_caption_style", patch: { uppercase: false } };
    expect(patch(edl, silent, threshold)).toEqual([[0, 2_000]]);
    expect(patch(edl, silent, style)).toEqual([[0, 2_000]]);
  });

  it("does not move cuts on a style change to an um-only clip", () => {
    const evidence: Analysis = {
      sourceDurationMs: 2_000,
      silences: [
        { startMs: 0, endMs: 500 },
        { startMs: 700, endMs: 2_000 },
      ],
    };
    const edl = compileInitialEdl([word("um", 500, 700, true)], evidence);
    const style = { op: "update_caption_style", patch: { uppercase: false } };
    expect(patch(edl, evidence, style)).toEqual([[0, 2_000]]);
    const remove = {
      op: "toggle_words_deleted",
      wordIds: ["um"],
      deleted: true,
    };
    expect(patch(edl, evidence, remove)).toBe("zero_frames");
  });
});
