// Graphics that a model wrote, and when their films still fit (SPEC.md §7.10).
import { describe, expect, it } from "vitest";
import {
  applyPatch, assetIdsOf, compileInitialEdl, type EdlOperation, type EdlV1, EdlV1Schema, FORMATS, type Generated, generatedPlans, drawnEdit, normalizeWords, ORIGINAL_STYLE, SceneElementSchema,
  sceneStatus, usedAssets,
} from "../src/index.ts";

const FILM = "11111111-1111-4111-8111-111111111111";
const PICTURE = "22222222-2222-4222-8222-222222222222";
const steps = { kind: "steps" as const, version: 1 as const, form: "chain" as const, rows: [{ wordIds: ["w_0003"] }, { wordIds: ["w_0005"] }] };
const drawn = (more: Partial<Generated> = {}): Generated => ({ kind: "generated", version: 1, assetId: FILM, wordIds: ["w_0003", "w_0004", "w_0005"], timing: "", instead: steps, ...more });

const words = normalizeWords(
  "Um so money drips out of the bucket every single day until nothing is left.".split(" ").map((text, index) => ({ text, startMs: index * 400, endMs: index * 400 + 400, confidence: 0.9, isFiller: false })), 6_000,
);
if (!words.ok) throw new Error("words");
const analysis = { sourceDurationMs: 6_000, silences: [] };
const plain = compileInitialEdl(words.words, analysis);
const apply = (edl: EdlV1, ...operations: EdlOperation[]): EdlV1 => {
  const result = applyPatch(edl, { summary: "x", operations }, analysis, "p", { requestedBy: "user", assetIds: [FILM, PICTURE] });
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};
const sceneWith = (element: object, layout = "corner") => ({
  op: "add_scene" as const,
  scene: { firstWordId: "w_0003", lastWordId: "w_0010", purpose: "Show it", layout, framing: { move: "hold" as const, wordId: null }, heading: null, elements: [element], reveals: [], returnsTo: null },
}) as EdlOperation;
const withFilm = (edl = plain, element = drawn()): EdlV1 => {
  const made = apply(edl, sceneWith(element));
  const timing = generatedPlans(made)[0]!.timing;
  return { ...made, scenes: made.scenes!.map((scene) => ({ ...scene, elements: [{ ...element, timing }] })) };
};
const kindOf = (edl: EdlV1, showsFilms?: boolean) => drawnEdit(edl, showsFilms).scenes![0]!.elements[0]!.kind;

describe("a generated graphic", () => {
  it("stands alone in a layout with room, and brings a built-in element that would work there too", () => {
    const works = (element: object, layout?: string) => {
      const result = applyPatch(plain, { summary: "x", operations: [sceneWith(element, layout)] }, analysis, "p", { requestedBy: "user", assetIds: [FILM] });
      return result.ok;
    };
    for (const layout of ["split", "corner", "graphic"]) expect(works(drawn(), layout), layout).toBe(true);
    for (const layout of ["speaker", "band", "cover"]) expect(works(drawn(), layout), layout).toBe(false);
    expect(works(drawn({ instead: { kind: "chapter", version: 1, wordIds: ["w_0003"], unit: null } }), "split")).toBe(false);
    expect(works(drawn({ instead: { ...steps, rows: [{ wordIds: ["w_0001"] }, { wordIds: ["w_0005"] }] } }))).toBe(false);
    expect(works(drawn({ assetId: PICTURE }))).toBe(false);
    // It cannot stand in for itself.
    expect(SceneElementSchema.safeParse(drawn({ instead: drawn() as never })).success).toBe(false);
  });

  it("names its film and what stands in for it", () => {
    expect(assetIdsOf(drawn({ instead: { kind: "asset", version: 1, assetId: PICTURE, treatment: "card" } as never }))).toEqual([FILM, PICTURE]);
  });

  it("is asked for with frames that are counted from the start of its scene", () => {
    const [plan] = generatedPlans(withFilm());
    const status = sceneStatus(withFilm()).get(plan!.scene.id)!;
    expect(status.active && status.endFrame - status.startFrame).toBe(plan!.durationInFrames);
    expect(plan!.words).toEqual([{ text: "money", startFrame: 0, endFrame: 12 }, { text: "drips", startFrame: 12, endFrame: 24 }, { text: "out", startFrame: 24, endFrame: 36 }]);
    expect(JSON.stringify(plan!.words)).not.toMatch(/Ms/);
  });
});

describe("the timing of a film", () => {
  const edl = withFilm();

  it("fits the edit that it was made for, also when a database changed the order of the fields", () => {
    expect(kindOf(edl)).toBe("generated");
    const turned = JSON.parse(JSON.stringify(edl), (_, value: unknown) =>
      typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).reverse()) : value) as EdlV1;
    expect(kindOf(EdlV1Schema.parse(turned))).toBe("generated");
  });

  it("still fits when only the time before the scene changes", () => {
    expect(kindOf(apply(edl, { op: "toggle_words_deleted", wordIds: ["w_0001"], deleted: true }))).toBe("generated");
  });

  it("no longer fits when the words, the format or the look change, and fits again when that is undone", () => {
    const cut = apply(edl, { op: "toggle_words_deleted", wordIds: ["w_0006"], deleted: true });
    expect(kindOf(cut)).toBe("steps");
    expect(kindOf(apply(cut, { op: "toggle_words_deleted", wordIds: ["w_0006"], deleted: false }))).toBe("generated");
    expect(kindOf(apply(edl, { op: "update_word_text", wordId: "w_0004", text: "leaks" } as never))).toBe("steps");
    expect(kindOf({ ...edl, meta: { ...edl.meta, ...FORMATS.horizontal } })).toBe("steps");
    expect(kindOf({ ...edl, style: { ...ORIGINAL_STYLE, colors: { ...ORIGINAL_STYLE.colors, ink: "#223344" } } })).toBe("steps");
    expect(kindOf({ ...edl, captionStyle: { ...edl.captionStyle, highlightColor: "#AA0000" } })).toBe("steps");
    // Where a caption is has nothing to do with it.
    expect(kindOf({ ...edl, captionStyle: { ...edl.captionStyle, positionY: 60 } })).toBe("generated");
  });

  it("does not count where transparent films cannot be played, or while there is none", () => {
    expect(kindOf(edl, false)).toBe("steps");
    expect(kindOf(apply(plain, sceneWith(drawn())))).toBe("steps");
    expect(drawnEdit(plain)).toBe(plain);
  });

  it("decides which files an edit needs", () => {
    const picture = { kind: "asset", version: 1, assetId: PICTURE, treatment: "card" } as unknown as Generated["instead"];
    const both = withFilm(plain, drawn({ instead: picture }));
    expect(usedAssets(both).map(({ assetId }) => assetId)).toEqual([FILM]);
    const cut = apply(both, { op: "toggle_words_deleted", wordIds: ["w_0006"], deleted: true });
    expect(usedAssets(cut).map(({ assetId }) => assetId)).toEqual([PICTURE]);
  });
});
