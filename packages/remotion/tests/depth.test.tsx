// Giant words behind the speaker. SPEC.md §7.7.
import { applyPatch, compileInitialEdl, type CutoutPart, type EdlV1, normalizeWords, ORIGINAL_STYLE, type Style, StyleSchema } from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getCaptionPages } from "../src/index.ts";
import { textWidth } from "../src/measure.ts";
import { getDepth, LETTERS, placeGiant, writeGiant } from "../src/scenes/depth.ts";
import { Graphics } from "../src/scenes/SceneLayer.tsx";
import { type Box, getShots, stageOf, STAGES } from "../src/scenes/stage.ts";
import { findStyleProblems } from "../src/style-check.ts";

const TALL = { width: 1_080, height: 1_920 } as const;
const WIDE = { width: 1_920, height: 1_080 } as const;
const HINDI = "कोई नहीं";
const noir: Style = StyleSchema.parse({ id: "noir", name: "Noir", giant: { letters: "narrow", outline: true } });
const formats = ["vertical", "horizontal"] as const;
const stages = [TALL, WIDE].flatMap((size) => [ORIGINAL_STYLE, noir].map((style) => stageOf(size, style)));

describe("the place of giant words", () => {
  it("is inside the picture, large, and never hidden too far, wherever the head is", () => {
    let found = 0;
    for (const stage of stages) {
      for (const text of ["No", "nobody", "instrument", "read out loud", HINDI]) {
        for (let top = 0; top < 0.5; top += 0.02) {
          for (const wide of [0.12, 0.25, 0.5]) {
            const head: Box = { x: stage.width * (0.5 - wide / 2), y: top * stage.height, width: wide * stage.width, height: 0.4 * stage.height };
            const place = placeGiant(text, [head], stage);
            if (!place) continue;
            found += 1;
            const letters = place.isNarrow ? "narrow" : "sans";
            const capital = place.size * LETTERS[letters].capital;
            const length = place.size * textWidth(place.isNarrow ? text.toUpperCase() : text, letters);
            expect(length).toBeLessThan(stage.width * 0.9);
            expect(place.baseline - capital).toBeGreaterThan(stage.height * 0.04);
            expect(capital).toBeGreaterThan(stage.height * 0.06);
            // Above the head half of the letters show. Else a part on each side does.
            const isAbove = place.baseline - head.y <= capital * 0.501;
            if (!isAbove) expect(head.width / length).toBeLessThan(0.43);
          }
        }
      }
    }
    expect(found).toBeGreaterThan(300);
  });

  it("is nowhere if a head fills the picture up to its top", () => {
    for (const stage of stages) {
      expect(placeGiant("nobody", [{ x: 0, y: 0, width: stage.width, height: stage.height * 0.6 }], stage)).toBeNull();
    }
  });

  it("uses the narrow letters only for text that they have", () => {
    const head = [{ x: 400, y: 600, width: 300, height: 400 }];
    expect(placeGiant("nobody", head, stages[1]!)?.isNarrow).toBe(true);
    expect(placeGiant(HINDI, head, stages[1]!)?.isNarrow).toBe(false);
    expect(placeGiant("nobody", head, STAGES.vertical)?.isNarrow).toBe(false);
  });

  it("drops the mark at the end, but not a question", () => {
    expect(["flow.", "Read,", "why?", "."].map((text) => writeGiant([{ text }]))).toEqual(["flow", "Read", "why?", "."]);
  });
});

describe("a scene with giant words", () => {
  const heard = normalizeWords(Array.from({ length: 30 }, (_, i) => ({ text: `word${i}`, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false })), 12_000);
  if (!heard.ok) throw new Error(heard.error.message);
  const analysis = { sourceDurationMs: 12_000, silences: [] };
  const faces = [{ x: 44, y: 30, width: 10, height: 25 }];
  const edit = (format: (typeof formats)[number]): EdlV1 => {
    const initial = compileInitialEdl(heard.words, analysis, "gentle", { format, picture: WIDE, shots: [{ startMs: 0, endMs: 12_000, faces }] });
    const [first, last, giant] = [5, 12, 7].map((at) => initial.words[at]!.id);
    const scene = {
      firstWordId: first, lastWordId: last, purpose: "x", layout: "speaker", framing: { move: "push_in", wordId: null }, heading: null,
      elements: [{ kind: "giant", version: 1, wordIds: [giant] }], reveals: [], returnsTo: null,
    };
    const result = applyPatch(initial, { summary: "x", operations: [{ op: "add_scene", scene }] } as never, analysis, "r", { requestedBy: "director" });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.edl;
  };
  const part = (startFrame: number, endFrame: number, more: Partial<CutoutPart> = {}): CutoutPart => ({
    startFrame, endFrame, offset: 0, isGood: true, heads: [{ x: 42, y: 24, width: 14, height: 32 }], ...more,
  });
  const depthOf = (edl: EdlV1, ...parts: CutoutPart[]) => getDepth(edl, getShots(edl), [{ url: "cutout.mp4", parts }]);
  const front = (edl: EdlV1, behind: ReadonlySet<string>) =>
    renderToStaticMarkup(<Graphics on="footage" shots={getShots(edl)} edl={edl} frame={90} behind={behind} />);

  it.each(formats)("has them behind the speaker, on the very frames of the video, when it is %s", (format) => {
    const edl = edit(format);
    const { scenes, behind } = depthOf(edl, part(45, 100), part(100, 175, { offset: 55 }));
    expect(scenes).toHaveLength(1);
    expect(scenes[0]).toMatchObject({ words: [{ text: "word7", startFrame: 84 }], url: "cutout.mp4", reels: [{ sourceStartFrame: 15, outputStartFrame: 60, length: 96 }] });
    expect(behind).toEqual(new Set([edl.scenes![0]!.id]));
    expect(front(edl, behind)).not.toContain("word7");
    expect(getCaptionPages(edl).flatMap(({ words }) => words.map(({ text }) => text))).not.toContain("word7");
  });

  it("has them in front if a frame has no good outline", () => {
    const edl = edit("vertical");
    const cases = [[], [part(45, 150)], [part(45, 175, { isGood: false })], [part(45, 100), part(100, 175, { isGood: false })], [part(45, 175, { heads: [] })]];
    for (const parts of cases) {
      const { scenes, behind } = depthOf(edl, ...parts);
      expect(scenes).toEqual([]);
      expect(front(edl, behind)).toContain("word7");
    }
    expect(getDepth(edl, getShots(edl)).scenes).toEqual([]);
  });

  it("still finds the frames after a cut before it", () => {
    const edl = edit("vertical");
    const cut = applyPatch(edl, { summary: "x", operations: [{ op: "toggle_words_deleted", wordIds: [edl.words[1]!.id], deleted: true }] }, analysis, "r2");
    if (!cut.ok) throw new Error(JSON.stringify(cut.error));
    const { startFrame } = getShots(cut.edl).find(({ scene }) => scene)!;
    expect(startFrame).toBeLessThan(60);
    expect(depthOf(cut.edl, part(45, 175)).scenes[0]!.reels).toMatchObject([{ sourceStartFrame: 15, outputStartFrame: startFrame }]);
  });
});

it("a style with giant words needs a speaker who fills the picture", () => {
  const problems = (more: object) => findStyleProblems(StyleSchema.parse({ id: "x", name: "X", ...more })).filter((text) => text.includes("giant"));
  expect(problems({})).toEqual([]);
  expect(problems({ layouts: { vertical: { speaker: { speaker: [8, 15, 84, 50] } } } })).toHaveLength(1);
});

it("a style that was saved before it had all of its parts still draws", () => {
  const { giant: _, footage: __, ...old } = ORIGINAL_STYLE;
  expect(stageOf(WIDE, old as Style).theme).toMatchObject({ giant: ORIGINAL_STYLE.giant, footage: ORIGINAL_STYLE.footage });
});
