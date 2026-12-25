import { describe, expect, it } from "vitest";
import { type Analysis, applyPatch, compileInitialEdl, type EdlV1, EdlV1Schema, type EdlOperation, normalizeWords, ORIGINAL_STYLE, type Style, StyleSchema } from "../src/index.ts";

const heard = "One two three".split(" ").map((text, i) => ({ text, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false }));
const words = normalizeWords(heard, 1_200);
if (!words.ok) throw new Error(words.error.message);
const analysis: Analysis = { sourceDurationMs: 1_200, silences: [] };
const old = compileInitialEdl(words.words, analysis);
const style: Style = StyleSchema.parse({
  id: "night", name: "Night", captions: { preset: "minimal-clean", highlightColor: "#112233", uppercase: true, vertical: { fontSize: 70, positionY: 60 }, horizontal: { fontSize: 50 } },
});
const apply = (edl: EdlV1, operation: EdlOperation, requestedBy: "user" | "director" = "user") =>
  applyPatch(edl, { summary: "x", operations: [operation] }, analysis, "r", { requestedBy, styles: [ORIGINAL_STYLE, style] });
const changed = (edl: EdlV1, operation: EdlOperation) => {
  const result = apply(edl, operation);
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};

describe("a style", () => {
  it("is optional in a document, which then stays exactly itself", () => {
    expect(old).not.toHaveProperty("style");
    expect(EdlV1Schema.parse(old)).toEqual(old);
    expect(old.captionStyle).toEqual(compileInitialEdl(words.words, analysis, "tight", { style: ORIGINAL_STYLE }).captionStyle);
  });

  it("is copied into a new document, with its captions for the format", () => {
    const [tall, wide] = (["vertical", "horizontal"] as const).map((format) => compileInitialEdl(words.words, analysis, "tight", { format, style }));
    expect(tall!.style).toEqual(style);
    expect(tall!.captionStyle).toEqual({ preset: "minimal-clean", textColor: "#FFFFFF", highlightColor: "#112233", uppercase: true, positionY: 60, fontSize: 70, wordsPerLine: 4 });
    expect(wide!.captionStyle).toMatchObject({ positionY: 85, fontSize: 50 });
    expect(changed(tall!, { op: "set_format", format: "horizontal" })).toEqual(wide);
  });

  it("changes the look at once, and keeps a size that the user set", () => {
    expect(changed(old, { op: "set_style", styleId: "night" })).toEqual({ ...compileInitialEdl(words.words, analysis, "tight", { style }) });
    const large = changed(old, { op: "update_caption_style", patch: { fontSize: 90, highlightColor: "#ABCDEF" } });
    expect(changed(large, { op: "set_style", styleId: "night" }).captionStyle).toMatchObject({ fontSize: 90, positionY: 60, highlightColor: "#112233" });
  });

  it("comes only from the server, and only the user chooses it", () => {
    expect(apply(old, { op: "set_style", styleId: "gone" })).toMatchObject({ ok: false, error: { code: "unknown_style", reference: "gone" } });
    expect(apply(old, { op: "set_style", styleId: "night" }, "director")).toMatchObject({ ok: false, error: { code: "not_allowed" } });
    expect(apply(old, { op: "set_style", styleId: "night", style } as never)).toMatchObject({ ok: false, error: { code: "invalid_patch" } });
    expect(applyPatch(old, { summary: "x", operations: [{ op: "set_style", styleId: "night" }] }, analysis, "r")).toMatchObject({ ok: false });
  });

  it("has only settings that exist", () => {
    for (const wrong of [{ id: "Bad Id" }, { colors: { paper: "red" } }, { colours: {} }, { layouts: { vertical: { split: { graphic: [50, 0, 10, 10] } } } }, { uses: { layouts: [] } }]) {
      expect(StyleSchema.safeParse({ id: "a", name: "A", ...wrong }).success, JSON.stringify(wrong)).toBe(false);
    }
  });
});
