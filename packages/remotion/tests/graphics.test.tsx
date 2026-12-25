// The graphics that are made of the speaker's words. SPEC.md §7.7.
import { type Analysis, applyPatch, compileInitialEdl, type EdlV1, ICONS, LINE_SHAPES, normalizeWords, ORIGINAL_STYLE, type Scene, sceneStatus, type Style, StyleSchema } from "@reelchemy/edl";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { getCaptionPages } from "../src/index.ts";
import { textWidth } from "../src/measure.ts";
import { planChat } from "../src/scenes/Chat.tsx";
import { placeSides } from "../src/scenes/Contrast.tsx";
import { planCurve } from "../src/scenes/Curve.tsx";
import { ICON_PATHS } from "../src/scenes/icons.ts";
import { placeIcons } from "../src/scenes/Icons.tsx";
import { captionArea, Graphics } from "../src/scenes/SceneLayer.tsx";
import { heightAt, linePath } from "../src/scenes/shapes.ts";
import { type Box, getShots, STAGES, stageOf } from "../src/scenes/stage.ts";
import { planSteps } from "../src/scenes/Steps.tsx";
import { fitWords, LINE_HEIGHT } from "../src/scenes/words.ts";

const text = "First you notice, then you pause, then you answer, and he asks why not.";
const heard = text.split(" ").map((word, i) => ({ text: word, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false }));
const words = normalizeWords(heard, heard.length * 400);
if (!words.ok) throw new Error(words.error.message);
const analysis: Analysis = { sourceDurationMs: heard.length * 400, silences: [] };
const id = (from: number, to = from) => words.words.slice(from, to + 1).map((word) => word.id);

function show(element: object, style: Style = ORIGINAL_STYLE, layout: Scene["layout"] = "split"): EdlV1 {
  if (!words.ok) throw new Error();
  const scene = { firstWordId: id(0)[0]!, lastWordId: id(13)[0]!, purpose: "x", layout, framing: { move: "hold" as const, wordId: null }, heading: null, elements: [{ version: 1, ...element } as never], reveals: [], returnsTo: null };
  const result = applyPatch(compileInitialEdl(words.words, analysis, "gentle", { style }), { summary: "x", operations: [{ op: "add_scene", scene }] }, analysis, "r");
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
}
const draw = (edl: EdlV1, frame: number) => renderToStaticMarkup(<Graphics shots={getShots(edl)} edl={edl} on="paper" frame={frame} />);
/** 12 frames a word. */
const frameOf = (word: number) => word * 12;

const inside = (a: Box, b: Box) => a.x >= b.x - 0.01 && a.y >= b.y - 0.01 && a.x + a.width <= b.x + b.width + 0.01 && a.y + a.height <= b.y + b.height + 0.01;
const apart = (a: Box, b: Box) => a.x + a.width <= b.x + 0.01 || b.x + b.width <= a.x + 0.01 || a.y + a.height <= b.y + 0.01 || b.y + b.height <= a.y + 0.01;
/** Every place that a graphic can get, in both formats, with and without a card. */
const studio = StyleSchema.parse({ id: "s", name: "S", graphics: { panel: {} } });
const areas = [...Object.values(STAGES), stageOf({ width: 1_080, height: 1_920 }, studio), stageOf({ width: 1_920, height: 1_080 }, studio)].flatMap(({ layouts }) => [layouts.split.graphic, layouts.corner.graphic, layouts.graphic.graphic, layouts.band.graphic]);

describe("the places of parts", () => {
  const expectClear = (boxes: readonly Box[], area: Box, about: string) => {
    boxes.forEach((box, index) => {
      expect(inside(box, area), about).toBe(true);
      for (const other of boxes.slice(index + 1)) expect(apart(box, other), about).toBe(true);
    });
  };

  it("lie inside the area and never on each other", () => {
    for (const [index, area] of areas.entries()) {
      expectClear(placeSides(area), area, `sides ${index}`);
      for (const count of [1, 2, 3, 4]) expectClear(placeIcons(count, area), area, `${count} icons ${index}`);
      for (const form of ["chain", "loop", "climb"] as const) {
        for (const count of [2, 3, 4, 5]) expectClear(planSteps(form, count, area).boxes, area, `${form} of ${count} in area ${index}`);
      }
    }
  });

  it("have an arrow from each step to the next, clear of all steps, and one more in a loop", () => {
    for (const [index, area] of areas.entries()) {
      for (const form of ["chain", "loop", "climb"] as const) {
        for (const count of [2, 3, 4, 5]) {
          const about = `${form} of ${count} in area ${index}`;
          const { boxes, arrows } = planSteps(form, count, area);
          expect(arrows, about).toHaveLength(form === "loop" ? count : count - 1);
          for (const arrow of arrows) {
            expect(arrow.length, about).toBeGreaterThan(2);
            for (const { x, y } of arrow) expect(boxes.every((box) => x <= box.x || x >= box.x + box.width || y <= box.y || y >= box.y + box.height), about).toBe(true);
          }
        }
      }
    }
  });

  it("keep the labels of a line inside, apart, and away from the line", () => {
    for (const area of areas) {
      for (const shape of LINE_SHAPES) {
        for (const places of [["start"], ["end"], ["middle"], ["start", "end"], ["start", "middle", "end"]] as const) {
          const about = `${shape} ${places.join()}`;
          const { plot, labels } = planCurve(shape, places, area);
          expectClear(labels.map(({ box }) => box), area, about);
          for (const { box } of labels) {
            for (let along = 0; along <= 1; along += 0.02) {
              const point = { x: plot.x + along * plot.width, y: plot.y + (1 - heightAt(shape, along)) * plot.height, width: 0, height: 0 };
              expect(apart(point, box), `${about} at ${along}`).toBe(true);
            }
          }
        }
      }
    }
  });
});

describe("words in a space", () => {
  it("fit in width and height, keep their order, and are as large as they can be", () => {
    const texts = [["Practice"], "every single morning before breakfast".split(" "), ["Internationalization", "matters"]];
    for (const one of texts) {
      const space = { size: 90, width: 300, height: 260, lines: 4 };
      const { size, lines } = fitWords(one, space);
      expect(lines.flat()).toEqual(one.map((_, index) => index));
      expect(lines.length * size * LINE_HEIGHT).toBeLessThanOrEqual(space.height);
      for (const line of lines) expect(textWidth(line.map((index) => one[index]).join(" "), "sans") * size).toBeLessThanOrEqual(space.width);
      expect(size).toBeGreaterThan(20);
    }
  });

  it("give every message room", () => {
    const long = Array(16).fill("wonderful") as string[];
    for (const area of areas) {
      const { size, bubbles } = planChat([long, long, ["No"], long], area);
      expect(size).toBeGreaterThan(17);
      expect(bubbles.reduce((sum, { lines }) => sum + lines.length * size * LINE_HEIGHT, 0)).toBeLessThan(area.height);
    }
  });
});

describe("a graphic of words", () => {
  const rows = (more: object = {}) => [{ wordIds: id(1, 2), ...more }, { wordIds: id(4, 5), ...more }, { wordIds: id(7, 8), ...more }];

  it("writes a phrase word by word in place of the caption", () => {
    const edl = show({ kind: "phrase", wordIds: id(0, 5), bigWordIds: id(2) });
    expect(draw(edl, frameOf(2) - 1)).toMatch(/opacity:0;[^"]*">notice,/);
    expect(draw(edl, frameOf(2) + 8)).toMatch(/opacity:1;[^"]*">notice,/);
    expect(draw(edl, frameOf(2) + 8)).toMatch(/opacity:0;[^"]*">pause,/);
    const shown = getCaptionPages(edl).flatMap((page) => page.words.map((word) => word.id));
    expect(shown).not.toEqual(expect.arrayContaining(id(2)));
    expect(shown).toEqual(expect.arrayContaining(id(7, 13)));
  });

  it("shows each part when its words are said, unless a reveal says otherwise", () => {
    const steps = show({ kind: "steps", form: "chain", rows: rows() });
    expect(draw(steps, frameOf(4) + 9)).toMatch(/opacity:1"><div>You( |<\/div><div>)pause/);
    expect(draw(steps, frameOf(4) + 9)).toMatch(/opacity:0"><div>You( |<\/div><div>)answer/);
    // The arrow to the second step only.
    expect(draw(steps, frameOf(4) + 9).match(/stroke-dashoffset="0"/g)).toHaveLength(2);
    const later = { ...steps, scenes: steps.scenes!.map((scene) => ({ ...scene, reveals: [{ element: 0, part: 0, wordId: id(9)[0]!, sound: null }] })) };
    expect(draw(later, frameOf(8))).toMatch(/opacity:0"><div>You( |<\/div><div>)notice/);
  });

  it("crosses out the side that is wrong, and draws lines only if asked", () => {
    const side = (from: number, more: object) => ({ wordIds: id(from, from + 1), line: null, rejected: false, ...more });
    const plain = draw(show({ kind: "contrast", rows: [side(1, { rejected: true }), side(4, {})] }), frameOf(9));
    expect(plain).not.toContain("<svg");
    expect(plain).toContain("calc(100% + 0.12em)");
    expect(draw(show({ kind: "contrast", rows: [side(1, { line: "flat" }), side(4, { line: "rising" })] }), frameOf(9)).match(/<svg/g)).toHaveLength(2);
  });

  it("draws a line up to the point that is named, and to its end after the last", () => {
    const edl = show({ kind: "curve", shape: "rising", rows: [{ wordIds: id(1, 2), at: "start" }, { wordIds: id(4, 5), at: "middle" }] });
    const endOf = (frame: number) => Number(/ L ([\d.]+) [\d.]+ L 0 /.exec(draw(edl, frame))?.[1] ?? 0);
    const full = endOf(frameOf(12));
    expect(endOf(frameOf(3) - 6)).toBe(0);
    expect(endOf(frameOf(4) + 3)).toBeCloseTo(full / 2, 0);
    expect(full).toBeGreaterThan(700);
  });

  it("types a message as it is heard, on the side of who says it", () => {
    const edl = show({ kind: "chat", rows: [{ wordIds: id(4, 5), side: "left" }, { wordIds: id(12, 13), side: "right" }] });
    expect(draw(edl, frameOf(12) + 8)).toMatch(/flex-end[^]*opacity:1">Why<\/span>[^]*opacity:0"> not\./);
    // "you pause," is a part of a longer sentence.
    expect(draw(edl, frameOf(12))).toMatch(/>You<\/span>[^]*> pause<\/span>/);
  });

  it("does not repeat a message in the caption, unless the message comes later", () => {
    const edl = show({ kind: "chat", rows: [{ wordIds: id(4, 5), side: "left" }] });
    const shown = (one: EdlV1) => getCaptionPages(one).flatMap((page) => page.words.map((word) => word.id));
    expect(shown(edl)).toEqual([...id(0, 3), ...id(6, 13)]);
    const at = (word: number) => ({ ...edl, scenes: edl.scenes!.map((scene) => ({ ...scene, reveals: [{ element: 0, part: 0, wordId: id(word)[0]!, sound: null }] })) });
    expect(shown(at(4))).toEqual(shown(edl));
    expect(shown(at(9))).toEqual(id(0, 13));
  });

  it("gives a takeaway beside the speaker the room of the caption in every style", () => {
    const list = JSON.parse(readFileSync(new URL("../../../styles/studio-cards/style.json", import.meta.url), "utf8")) as object;
    for (const style of [ORIGINAL_STYLE, StyleSchema.parse(list)]) {
      for (const size of [{ width: 1_080, height: 1_920 }, { width: 1_920, height: 1_080 }] as const) {
        const { x, width } = captionArea(show({ kind: "chat", rows: [{ wordIds: id(1), side: "left" }] }, style).captionStyle, stageOf(size as Parameters<typeof stageOf>[0], style));
        expect(width).toBeGreaterThan(size.width * 0.7);
        expect(x + width / 2).toBeCloseTo(size.width / 2, 0);
      }
    }
  });

  it("has a drawing for every icon, and a line for every shape", () => {
    expect(Object.keys(ICON_PATHS).sort()).toEqual([...ICONS].sort());
    const html = draw(show({ kind: "icons", rows: rows({ icon: "idea" }) }), frameOf(9));
    expect(html.split(ICON_PATHS.idea)).toHaveLength(4);
    for (const shape of LINE_SHAPES) expect(linePath(shape, 100, 100)).not.toContain("NaN");
  });

  it("is drawn in every layout and style without a gap in time", () => {
    const elements = [
      { kind: "phrase", wordIds: id(0, 5), bigWordIds: id(2) }, { kind: "steps", form: "loop", rows: rows() }, { kind: "icons", rows: rows({ icon: "star" }) },
      { kind: "chat", rows: rows({ side: "left" }) }, { kind: "curve", shape: "peak", rows: [{ wordIds: id(4, 5), at: "middle" }] },
    ];
    for (const element of elements) {
      for (const style of [ORIGINAL_STYLE, studio]) {
        for (const layout of ["split", "corner", "graphic", "band"] as const) {
          const edl = show(element, style, layout);
          expect([...sceneStatus(edl).values()][0]!.active).toBe(true);
          for (const frame of [0, 40, 100, 150]) expect(draw(edl, frame)).not.toContain("NaN");
        }
      }
    }
  });
});

describe("the contract", () => {
  it("refuses large words of another phrase, two labels in one place, and a graphic on the face", () => {
    expect(() => show({ kind: "phrase", wordIds: id(0, 4), bigWordIds: id(6) })).toThrow("part of the phrase");
    expect(() => show({ kind: "curve", shape: "flat", rows: [{ wordIds: id(1), at: "end" }, { wordIds: id(4), at: "end" }] })).toThrow("one label");
    expect(() => show({ kind: "chat", rows: [{ wordIds: id(1), side: "left" }] }, ORIGINAL_STYLE, "speaker")).toThrow("speaker layout");
  });
});
