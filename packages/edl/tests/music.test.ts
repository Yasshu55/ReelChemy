import { describe, expect, it } from "vitest";
import {
  type Analysis,
  applyPatch,
  ChatPatchResponseSchema,
  compileInitialEdl,
  EdlV1Schema,
  normalizeWords,
  type PatchContext,
  usedAssets,
} from "../src/index.ts";

// Music of the user, and how a scene begins (SPEC.md §7.8, §7.9).

const PIECE = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const analysis: Analysis = { sourceDurationMs: 6_000, silences: [] };
const words = normalizeWords(
  Array.from({ length: 12 }, (_, i) => ({ text: `word${i}`, startMs: i * 450, endMs: i * 450 + 400, confidence: 0.9, isFiller: false })),
  6_000,
);
if (!words.ok) throw new Error(words.error.code);
const base = compileInitialEdl(words.words, analysis);
const music = { assetId: PIECE, volume: 0.6, duck: 0.7 };
const apply = (operation: object, edl = base, context: PatchContext = { musicIds: [PIECE] }) => applyPatch(edl, { summary: "x", operations: [operation] }, analysis, "r", context);
const done = (...given: Parameters<typeof apply>) => {
  const result = apply(...given);
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};
const refusal = (...given: Parameters<typeof apply>) => {
  const result = apply(...given);
  return result.ok ? null : [result.error.code, result.error.reference];
};

describe("set_music", () => {
  it("puts one piece under the video, changes it, and takes it out without a trace", () => {
    expect("music" in base).toBe(false);
    const edl = done({ op: "set_music", music });
    expect(edl).toEqual({ ...base, music });
    expect(EdlV1Schema.parse(edl)).toEqual(edl);
    expect(done({ op: "set_music", music: { ...music, volume: 0.3, duck: 0 } }, edl).music).toEqual({ ...music, volume: 0.3, duck: 0 });
    expect(done({ op: "set_music", music: null }, edl)).toEqual(base);
    expect(done({ op: "set_music", music: null })).toEqual(base);
  });

  it("takes only a piece of this project, or the one that plays already", () => {
    expect(refusal({ op: "set_music", music: { ...music, assetId: OTHER } })).toEqual(["unknown_asset", OTHER]);
    expect(refusal({ op: "set_music", music }, base, {})).toEqual(["unknown_asset", PIECE]);
    // A picture is no music, although it belongs to the project.
    expect(refusal({ op: "set_music", music }, base, { assetIds: [PIECE] })).toEqual(["unknown_asset", PIECE]);
    const edl = done({ op: "set_music", music });
    expect(done({ op: "set_music", music: { ...music, volume: 0.2 } }, edl, {}).music?.volume).toBe(0.2);
    expect(refusal({ op: "set_music", music: { ...music, assetId: OTHER } }, edl, {})).toEqual(["unknown_asset", OTHER]);
  });

  it("changes one thing at a time, and only if there is music", () => {
    const edl = done({ op: "set_music", music });
    const quieter = done({ op: "update_music", patch: { volume: 0.2 } }, edl, {});
    expect(done({ op: "update_music", patch: { duck: 0.1 } }, quieter, {}).music).toEqual({ assetId: PIECE, volume: 0.2, duck: 0.1 });
    expect(refusal({ op: "update_music", patch: { volume: 0.2 } })).toEqual(["unknown_asset", null]);
    for (const patch of [{}, { volume: 2 }, { assetId: OTHER }]) expect(refusal({ op: "update_music", patch }, edl)?.[0]).toBe("invalid_patch");
    expect(refusal({ op: "update_music", patch: { duck: 0 } }, edl, { requestedBy: "director" })?.[0]).toBe("not_allowed");
  });

  it("belongs to the user alone", () => {
    expect(refusal({ op: "set_music", music }, base, { musicIds: [PIECE], requestedBy: "director" })?.[0]).toBe("not_allowed");
    expect(refusal({ op: "set_music", music: null }, done({ op: "set_music", music }), { requestedBy: "director" })?.[0]).toBe("not_allowed");
    expect(ChatPatchResponseSchema.safeParse({ summary: "x", operations: [{ op: "set_music", music }] }).success).toBe(false);
  });

  it.each([{ volume: 0 }, { volume: 1.1 }, { duck: -0.1 }, { duck: 2 }, { assetId: "x" }, { url: "https://example.com/a.mp3" }])("refuses %j", (wrong) => {
    expect(refusal({ op: "set_music", music: { ...music, ...wrong } })?.[0]).toBe("invalid_patch");
  });

  it("is a file that the export needs, in no scene", () => {
    expect(usedAssets(base)).toEqual([]);
    expect(usedAssets(done({ op: "set_music", music }))).toEqual([{ assetId: PIECE, sceneId: null }]);
  });
});

describe("the transition of a scene", () => {
  const scene = {
    firstWordId: words.words[0]!.id, lastWordId: words.words[9]!.id, purpose: "x", layout: "split", framing: { move: "hold", wordId: null },
    heading: null, elements: [{ kind: "paper_stack", version: 1 }], reveals: [], returnsTo: null,
  };
  const change = (edl: typeof base, patch: object) => done({ op: "update_scene", id: edl.scenes![0]!.id, patch }, edl);

  it("is there only if somebody chose one", () => {
    const usual = done({ op: "add_scene", scene });
    expect("transition" in usual.scenes![0]!).toBe(false);
    const slid = change(usual, { transition: "slide" });
    expect(slid.scenes![0]).toEqual({ ...usual.scenes![0], transition: "slide" });
    // Other changes keep it, and null brings the very same scene back.
    expect(change(slid, { heading: "A title" }).scenes![0]).toMatchObject({ heading: "A title", transition: "slide" });
    expect(change(slid, { transition: null })).toEqual(usual);
    expect(change(usual, { heading: "A title" }).scenes![0]).not.toHaveProperty("transition");
    expect(done({ op: "add_scene", scene: { ...scene, transition: "cut" } }).scenes![0]!.transition).toBe("cut");
  });

  it("is one of four", () => {
    const edl = done({ op: "add_scene", scene });
    expect(refusal({ op: "add_scene", scene: { ...scene, transition: "wipe" } })?.[0]).toBe("invalid_patch");
    expect(refusal({ op: "update_scene", id: edl.scenes![0]!.id, patch: { transition: "" } }, edl)?.[0]).toBe("invalid_patch");
  });
});
