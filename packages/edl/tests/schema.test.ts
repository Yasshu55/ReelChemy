import { describe, expect, it } from "vitest";
import {
  AnalysisSchema,
  EdlPatchResponseSchema,
  EdlV1Schema,
  TranscriptInputWordSchema,
  TranscriptSchema,
} from "../src/index.ts";

const word = (id: string, startMs: number, endMs: number) => ({
  id,
  text: "hello",
  startMs,
  endMs,
  confidence: 0.9,
  timing: "measured",
});
const segment = (startMs: number, endMs: number) => ({
  id: `seg_${startMs}_${endMs}`,
  startMs,
  endMs,
});
const overlay = { text: "Title", anchorWordId: "w_0001" };
const cue = { type: "pop", anchorWordId: "w_0001" };

const base = {
  version: 1,
  meta: { fps: 30, width: 1080, height: 1920, sourceDurationMs: 10_000 },
  keepSegments: [segment(0, 10_000)],
  words: [word("w_0001", 0, 500), word("w_0002", 500, 900)],
  captionStyle: {},
};

const edl = (changes: object) => EdlV1Schema.safeParse({ ...base, ...changes });
const patch = (...operations: unknown[]) =>
  EdlPatchResponseSchema.safeParse({ summary: "Edit", operations });

/** Paths of every reported problem, so a test cannot pass for another reason. */
function problems(result: {
  success: boolean;
  error?: { issues: { path: PropertyKey[] }[] } | undefined;
}): string[] {
  return result.error?.issues.map((issue) => issue.path.join(".")) ?? [];
}

describe("EDL", () => {
  it("has one of the two formats, and never a mix of them", () => {
    const sized = (width: number, height: number) => edl({ meta: { ...base.meta, width, height } });
    expect(sized(1920, 1080).success).toBe(true);
    for (const [width, height] of [[1080, 1080], [1920, 1920], [720, 1280]] as const) {
      expect(problems(sized(width, height)).every((path) => path.startsWith("meta")), `${width}x${height}`).toBe(true);
      expect(sized(width, height).success).toBe(false);
    }
  });

  it("fills the documented defaults", () => {
    const parsed = EdlV1Schema.parse(base);
    expect(parsed).toMatchObject({
      silenceThresholdMs: 150,
      paddingMs: 60,
      manualCuts: [],
      overlays: [],
      sfx: [],
      captionStyle: {
        preset: "bold-pop",
        positionY: 72,
        fontSize: 62,
        wordsPerLine: 3,
        textColor: "#FFFFFF",
        highlightColor: "#FACC15",
        uppercase: true,
      },
    });
    expect(parsed.words[0]).toMatchObject({
      isFiller: false,
      deleted: false,
      emphasis: "none",
    });
  });

  it("rejects extra keys at every level", () => {
    expect(edl({ extra: 1 }).success).toBe(false);
    expect(problems(edl({ meta: { ...base.meta, extra: 1 } }))).toEqual(["meta"]);
    expect(problems(edl({ captionStyle: { extra: 1 } }))).toEqual([
      "captionStyle",
    ]);
    expect(
      problems(edl({ words: [{ ...word("w_0001", 0, 500), extra: 1 }] })),
    ).toEqual(["words.0"]);
    expect(
      problems(edl({ keepSegments: [{ ...segment(0, 10_000), extra: 1 }] })),
    ).toEqual(["keepSegments.0"]);
    expect(
      problems(edl({ overlays: [{ ...overlay, id: "o", extra: 1 }] })),
    ).toEqual(["overlays.0"]);
    expect(problems(edl({ sfx: [{ ...cue, id: "s", extra: 1 }] }))).toEqual([
      "sfx.0",
    ]);
  });

  it.each([
    ["reversed", segment(500, 400)],
    ["empty", segment(500, 500)],
    ["past the source", segment(0, 10_001)],
    ["negative", segment(-1, 500)],
    ["fractional", segment(0, 500.5)],
  ])("rejects a %s keep or manual cut", (_name, bad) => {
    expect(edl({ keepSegments: [bad] }).success).toBe(false);
    expect(edl({ manualCuts: [bad] }).success).toBe(false);
  });

  it("rejects overlapping or unordered keeps and words", () => {
    expect(
      problems(edl({ keepSegments: [segment(0, 600), segment(599, 900)] })),
    ).toEqual(["keepSegments.1.startMs"]);
    expect(
      problems(edl({ keepSegments: [segment(600, 900), segment(0, 300)] })),
    ).toEqual(["keepSegments.1.startMs"]);
    expect(
      problems(edl({ words: [word("a", 0, 500), word("b", 499, 900)] })),
    ).toEqual(["words.1.startMs"]);
    expect(
      edl({ keepSegments: [segment(0, 600), segment(600, 900)] }).success,
    ).toBe(true);
  });

  it("rejects duplicate ids in every list", () => {
    const dup = (startMs: number) => ({ id: "x", startMs, endMs: startMs + 9 });
    expect(problems(edl({ keepSegments: [dup(0), dup(10)] }))).toEqual([
      "keepSegments.1.id",
    ]);
    expect(problems(edl({ manualCuts: [dup(0), dup(10)] }))).toEqual([
      "manualCuts.1.id",
    ]);
    expect(
      problems(edl({ words: [word("w", 0, 5), word("w", 5, 9)] })),
    ).toEqual(["words.1.id"]);
    const o = { ...overlay, id: "o" };
    expect(problems(edl({ overlays: [o, o] }))).toEqual(["overlays.1.id"]);
    const s = { ...cue, id: "s" };
    expect(problems(edl({ sfx: [s, s] }))).toEqual(["sfx.1.id"]);
  });

  it("rejects overlays and cues anchored to unknown words", () => {
    expect(
      problems(edl({ overlays: [{ ...overlay, id: "o", anchorWordId: "no" }] })),
    ).toEqual(["overlays.0.anchorWordId"]);
    expect(
      problems(edl({ sfx: [{ ...cue, id: "s", anchorWordId: "no" }] })),
    ).toEqual(["sfx.0.anchorWordId"]);
  });

  it("enforces limits", () => {
    const meta = (sourceDurationMs: number) => ({
      meta: { ...base.meta, sourceDurationMs },
    });
    expect(edl(meta(300_000)).success).toBe(true);
    expect(edl(meta(300_001)).success).toBe(false);
    expect(edl({ silenceThresholdMs: 149 }).success).toBe(false);
    expect(edl({ silenceThresholdMs: 1_501 }).success).toBe(false);
    expect(edl({ paddingMs: 201 }).success).toBe(false);
    expect(edl({ keepSegments: [] }).success).toBe(false);
    expect(edl({ words: [] }).success).toBe(true);
    const titles = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ ...overlay, id: `o${i}` }));
    expect(edl({ overlays: titles(8) }).success).toBe(true);
    expect(edl({ overlays: titles(9) }).success).toBe(false);
    const cues = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ ...cue, id: `s${i}` }));
    expect(edl({ sfx: cues(12) }).success).toBe(true);
    expect(edl({ sfx: cues(13) }).success).toBe(false);
    // Twelve for every minute that has begun.
    expect(edl({ ...meta(60_001), sfx: cues(24) }).success).toBe(true);
    expect(edl({ ...meta(60_001), sfx: cues(25) }).success).toBe(false);
  });

  it("requires timing provenance and an explicit unknown confidence", () => {
    const { timing: _timing, ...untimed } = word("w_0001", 0, 500);
    expect(problems(edl({ words: [untimed] }))).toEqual(["words.0.timing"]);
    const { confidence: _confidence, ...unsure } = word("w_0001", 0, 500);
    expect(problems(edl({ words: [unsure] }))).toEqual(["words.0.confidence"]);
    expect(
      edl({ words: [{ ...word("w_0001", 0, 500), confidence: null }] }).success,
    ).toBe(true);
  });
});

describe("analysis", () => {
  const analysis = (...silences: object[]) =>
    AnalysisSchema.safeParse({ sourceDurationMs: 1_000, silences });

  it("accepts ordered silences and none at all", () => {
    expect(analysis().success).toBe(true);
    expect(
      analysis({ startMs: 0, endMs: 150 }, { startMs: 800, endMs: 1_000 })
        .success,
    ).toBe(true);
  });

  it("rejects bad bounds, overlap and extra keys", () => {
    expect(problems(analysis({ startMs: 0, endMs: 1_001 }))).toEqual([
      "silences.0.endMs",
    ]);
    expect(problems(analysis({ startMs: 5, endMs: 5 }))).toEqual([
      "silences.0.endMs",
    ]);
    expect(
      problems(analysis({ startMs: 0, endMs: 200 }, { startMs: 199, endMs: 400 })),
    ).toEqual(["silences.1.startMs"]);
    expect(problems(analysis({ startMs: 0, endMs: 200, db: -32 }))).toEqual([
      "silences.0",
    ]);
  });
});

describe("transcript", () => {
  const spoken = { ...word("w_0001", 0, 500), isFiller: false };
  const transcript = (...words: object[]) =>
    TranscriptSchema.safeParse({
      provider: "deepgram",
      model: "nova-3",
      mode: "default",
      providerRequestId: null,
      words,
    });

  it("accepts an empty transcript", () => {
    expect(transcript().success).toBe(true);
    expect(transcript(spoken).success).toBe(true);
  });

  it("rejects missing or unlabeled times after repair", () => {
    expect(problems(transcript({ ...spoken, startMs: null }))).toEqual([
      "words.0.startMs",
    ]);
    expect(problems(transcript({ ...spoken, timing: "guessed" }))).toEqual([
      "words.0.timing",
    ]);
    const { timing: _timing, ...unlabeled } = spoken;
    expect(problems(transcript(unlabeled))).toEqual(["words.0.timing"]);
  });

  it("rejects overlapping words and duplicate ids", () => {
    expect(
      problems(transcript(spoken, { ...spoken, id: "b", startMs: 499 })),
    ).toEqual(["words.1.startMs"]);
    expect(
      problems(transcript(spoken, { ...spoken, startMs: 500, endMs: 600 })),
    ).toEqual(["words.1.id"]);
  });

  it("allows missing times only from the adapter, and never seconds", () => {
    const input = {
      text: "um",
      startMs: null,
      endMs: 200,
      confidence: null,
      isFiller: true,
    };
    expect(TranscriptInputWordSchema.safeParse(input).success).toBe(true);
    expect(
      TranscriptInputWordSchema.safeParse({ ...input, startMs: 0.12 }).success,
    ).toBe(false);
  });
});

describe("patch operations", () => {
  const valid = [
    { op: "update_caption_style", patch: { textColor: "#00FF00" } },
    { op: "set_word_emphasis", wordIds: ["w_0001"], emphasis: "accent" },
    { op: "update_word_text", wordId: "w_0001", text: "Hi" },
    { op: "toggle_words_deleted", wordIds: ["w_0001"], deleted: true },
    { op: "set_segment_deleted", segmentId: "seg_0_1", deleted: true },
    { op: "add_overlay", overlay },
    { op: "update_overlay", id: "o", patch: { scale: 1.2 } },
    { op: "remove_overlay", id: "o" },
    { op: "add_sfx", sfx: cue },
    { op: "remove_sfx", id: "s" },
    { op: "set_silence_threshold", thresholdMs: 300 },
  ];

  it.each(valid.map((operation) => [operation.op, operation] as const))(
    "accepts %s and rejects extra keys on it",
    (_name, operation) => {
      expect(patch(operation).success).toBe(true);
      expect(problems(patch({ ...operation, extra: 1 }))).toEqual([
        "operations.0",
      ]);
    },
  );

  it("keeps omitted style and overlay fields omitted", () => {
    const parsed = EdlPatchResponseSchema.parse({
      summary: "Recolor",
      operations: [valid[0], valid[6]],
    });
    expect(parsed.operations).toStrictEqual([valid[0], valid[6]]);
  });

  it("rejects guessed timestamps wherever a model could put them", () => {
    const times = { startMs: 100, endMs: 200 };
    for (const operation of valid) {
      expect(patch({ ...operation, ...times }).success, operation.op).toBe(false);
    }
    expect(
      problems(patch({ op: "add_overlay", overlay: { ...overlay, ...times } })),
    ).toEqual(["operations.0.overlay"]);
    expect(
      problems(patch({ op: "add_sfx", sfx: { ...cue, startMs: 100 } })),
    ).toEqual(["operations.0.sfx"]);
    expect(
      problems(
        patch({ op: "update_overlay", id: "o", patch: { scale: 1, ...times } }),
      ),
    ).toEqual(["operations.0.patch"]);
  });

  it("rejects client-chosen ids on added items", () => {
    expect(
      patch({ op: "add_overlay", overlay: { ...overlay, id: "mine" } }).success,
    ).toBe(false);
    expect(patch({ op: "add_sfx", sfx: { ...cue, id: "mine" } }).success).toBe(
      false,
    );
  });

  it("rejects empty patches, blank or repeated ids and bad bounds", () => {
    const bad = [
      { op: "update_caption_style", patch: {} },
      { op: "update_caption_style", patch: { textColor: undefined } },
      { op: "update_caption_style", patch: { textColor: "red" } },
      { op: "update_overlay", id: "o", patch: {} },
      { op: "set_word_emphasis", wordIds: [], emphasis: "hook" },
      { op: "set_word_emphasis", wordIds: ["a", "a"], emphasis: "hook" },
      { op: "set_word_emphasis", wordIds: [" "], emphasis: "hook" },
      { op: "update_word_text", wordId: "a", text: "  " },
      { op: "update_word_text", wordId: "a", text: "x".repeat(65) },
      { op: "set_silence_threshold", thresholdMs: 149 },
      { op: "set_silence_threshold", thresholdMs: 1_501 },
      { op: "render", flags: "-y" },
    ];
    for (const operation of bad) {
      expect(patch(operation).success, JSON.stringify(operation)).toBe(false);
    }
  });

  it("bounds the summary and the number of operations", () => {
    const response = (summary: string, count: number) =>
      EdlPatchResponseSchema.safeParse({
        summary,
        operations: Array.from({ length: count }, () => valid[10]),
      }).success;
    expect(response("x".repeat(200), 200)).toBe(true);
    expect(response("x".repeat(201), 1)).toBe(false);
    expect(response("  ", 1)).toBe(false);
    expect(response("ok", 0)).toBe(false);
    expect(response("ok", 201)).toBe(false);
  });
});
