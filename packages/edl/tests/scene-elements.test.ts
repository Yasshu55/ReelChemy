// What may stand together in a scene, SPEC.md §4.
import { describe, expect, it } from "vitest";
import { EdlPatchResponseSchema, phrasesOfElement, SceneElementSchema, StyleSchema } from "../src/index.ts";

const problemsOf = (layout: string, elements: object[]) => {
  const scene = {
    firstWordId: "w_1", lastWordId: "w_9", purpose: "Show it", layout, framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null,
    elements: elements.map((element) => ({ version: 1, ...element })),
  };
  const result = EdlPatchResponseSchema.safeParse({ summary: "x", operations: [{ op: "add_scene", scene }] });
  return result.error?.issues.map(({ message }) => message) ?? [];
};
const clip = (digit: number, more: object = {}) => ({ kind: "clip", assetId: `${String(digit).repeat(8)}-1111-4111-8111-111111111111`, treatment: "full", ...more });
const chapter = { kind: "chapter", wordIds: ["w_2", "w_3"], unit: "step" };

describe("full clips", () => {
  it("fill the picture alone, or two and three together", () => {
    for (const count of [1, 2, 3]) expect(problemsOf("cover", [1, 2, 3].slice(0, count).map((digit) => clip(digit)))).toEqual([]);
    expect(problemsOf("cover", [1, 2, 3, 4].map((digit) => clip(digit)))).toContainEqual(expect.stringMatching(/up to 3/));
    expect(problemsOf("band", [clip(1)])).toEqual([]);
    for (const layout of ["band", "split"]) expect(problemsOf(layout, [clip(1), clip(2)])).toContainEqual(expect.stringMatching(/full clips stand alone/));
    expect(problemsOf("cover", [clip(1), { kind: "paper_stack" }])).toEqual(["the cover layout shows only full clips"]);
  });

  it("can have up to four spoken words, and older ones have none", () => {
    expect(problemsOf("cover", [clip(1, { labelWordIds: ["w_2", "w_3"] })])).toEqual([]);
    expect(problemsOf("cover", [clip(1, { labelWordIds: ["w_1", "w_2", "w_3", "w_4", "w_5"] })])).toHaveLength(1);
    const old = SceneElementSchema.parse({ ...clip(1), version: 1 });
    expect(old).toEqual({ ...clip(1), version: 1 });
    expect(phrasesOfElement(old)).toEqual([]);
  });
});

it("a chapter stands alone, and nothing else than the unit is given", () => {
  expect(problemsOf("graphic", [chapter])).toEqual([]);
  expect(problemsOf("graphic", [{ ...chapter, unit: null }])).toEqual([]);
  expect(problemsOf("split", [chapter])).toEqual(["a chapter stands alone in the layout graphic"]);
  expect(problemsOf("graphic", [chapter, { kind: "paper_stack" }])).toEqual(["a chapter stands alone in the layout graphic"]);
  expect(problemsOf("graphic", [{ ...chapter, number: 3 }])).toHaveLength(1);
  expect(problemsOf("graphic", [{ ...chapter, unit: "disaster" }])).toHaveLength(1);
});

it("the new settings of a style change nothing where they are missing", () => {
  expect(StyleSchema.parse({ id: "a", name: "A", graphics: { panel: {} } })).toMatchObject({
    colors: { shine: null },
    background: { pattern: "grid" },
    captions: { focus: { as: "usual", scale: 1, uppercase: false } },
    graphics: { panel: { layouts: ["split", "corner", "graphic", "band"] }, onSheet: {}, chapter: "leaves", clips: "edges" },
    window: { edge: "clean" },
  });
});
