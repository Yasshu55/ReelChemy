// Which parts of a video get an outline of the people. SPEC.md §7.7.
import { describe, expect, it } from "vitest";
import {
  type Analysis, applyPatch, compileInitialEdl, type CutoutPart, giantStretches, limitStretches, MAX_CUTOUT_FRAMES, normalizeWords, SceneSchema, shotsIn, uncovered,
} from "../src/index.ts";

const heard = Array.from({ length: 50 }, (_, i) => ({ text: `word${i}`, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false }));
const words = normalizeWords(heard, 20_000);
if (!words.ok) throw new Error(words.error.message);
const analysis: Analysis = { sourceDurationMs: 20_000, silences: [] };
const id = (index: number) => words.words[index]!.id;
const sceneOf = (first: number, last: number, more: object = {}) => ({
  firstWordId: id(first), lastWordId: id(last), purpose: "x", layout: "speaker", framing: { move: "hold", wordId: null }, heading: null,
  elements: [{ kind: "giant", version: 1, wordIds: [id(first)] }], reveals: [], returnsTo: null, ...more,
});
const edit = (...operations: object[]) => {
  const initial = compileInitialEdl(words.words, analysis, "gentle");
  if (operations.length === 0) return initial;
  const result = applyPatch(initial, { summary: "x", operations } as never, analysis, "r", { requestedBy: "director" });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.edl;
};
const add = (scene: object) => ({ op: "add_scene", scene });

describe("stretches", () => {
  it("cover each scene with giant words and a little around it, on a fixed grid", () => {
    // Words 10 to 14 are the frames 120 to 180.
    expect(giantStretches(edit(add(sceneOf(10, 14))))).toEqual([{ startFrame: 105, endFrame: 195 }]);
    expect(giantStretches(edit(add(sceneOf(10, 14, { elements: [{ kind: "takeaway", version: 1, wordIds: [id(10)] }] }))))).toEqual([]);
    expect(giantStretches(edit())).toEqual([]);
  });

  it("stay the same when words before them are cut", () => {
    const plain = edit(add(sceneOf(10, 14)));
    const removed = applyPatch(plain, { summary: "x", operations: [{ op: "toggle_words_deleted", wordIds: [id(2), id(3)], deleted: true }] }, analysis, "r2");
    if (!removed.ok) throw new Error(JSON.stringify(removed.error));
    expect(giantStretches(removed.edl)).toEqual(giantStretches(plain));
  });

  it("become one if they touch, and stop at the most that is reasonable", () => {
    expect(giantStretches(edit(add(sceneOf(10, 14)), add(sceneOf(16, 20))))).toEqual([{ startFrame: 105, endFrame: 270 }]);
    const long = { startFrame: 0, endFrame: MAX_CUTOUT_FRAMES - 10 };
    expect(limitStretches([long, { startFrame: 5_000, endFrame: 5_011 }])).toEqual([long]);
    expect(limitStretches([long, { startFrame: 5_000, endFrame: 5_010 }])).toHaveLength(2);
  });

  it("are split where the camera changes, without a gap", () => {
    const face = { x: 1, y: 2, width: 3, height: 4 };
    const views = [{ startMs: 0, endMs: 1_000, faces: [] }, { startMs: 1_000, endMs: 2_000, faces: [face] }];
    expect(shotsIn({ startFrame: 15, endFrame: 90 }, views)).toEqual([
      { startFrame: 15, endFrame: 30, faces: [] },
      { startFrame: 30, endFrame: 90, faces: [face] },
    ]);
    expect(shotsIn({ startFrame: 40, endFrame: 50 }, views)).toEqual([{ startFrame: 40, endFrame: 50, faces: [face] }]);
    expect(shotsIn({ startFrame: 0, endFrame: 5 }, [])).toEqual([{ startFrame: 0, endFrame: 5, faces: [] }]);
  });

  it("are missing until parts cover them without a gap", () => {
    const part = (startFrame: number, endFrame: number): CutoutPart => ({ startFrame, endFrame, offset: 0, isGood: true, heads: [] });
    const wanted = [{ startFrame: 10, endFrame: 40 }];
    expect(uncovered(wanted, [part(20, 40), part(10, 20)])).toEqual([]);
    expect(uncovered(wanted, [part(0, 60)])).toEqual([]);
    for (const parts of [[], [part(10, 39)], [part(11, 40)], [part(10, 20), part(21, 40)]]) expect(uncovered(wanted, parts)).toEqual(wanted);
  });
});

describe("giant words", () => {
  const read = (more: object) => SceneSchema.safeParse({ id: "scene_1", ...sceneOf(0, 6, more) }).success;
  const giant = (count: number) => ({ kind: "giant", version: 1, wordIds: Array.from({ length: count }, (_, i) => id(i)) });

  it("are one to three words, alone with the speaker", () => {
    expect([1, 3].map((count) => read({ elements: [giant(count)] }))).toEqual([true, true]);
    expect([0, 4].map((count) => read({ elements: [giant(count)] }))).toEqual([false, false]);
    expect(read({ elements: [giant(1)], layout: "split" })).toBe(false);
    expect(read({ elements: [giant(1), { kind: "takeaway", version: 1, wordIds: [id(4)] }] })).toBe(false);
  });
});
