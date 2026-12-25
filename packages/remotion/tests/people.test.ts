// Who is in the picture, and that nobody is cut in half. SPEC.md §7.7.
import { applyPatch, compileInitialEdl, type EdlV1, type Face, normalizeWords, type SeenShot } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import { countCutFaces } from "../src/face-check.ts";
import { planFilm } from "../src/scenes/film.ts";
import { framePeople, type Pane, zoomInto } from "../src/scenes/people.ts";
import { getShots, STAGES } from "../src/scenes/stage.ts";

const WIDE = { width: 1_920, height: 1_080 };
const TALL = { width: 1_080, height: 1_920 };
const face = (x: number, y = 25, width = 12, height = 24): Face => ({ x, y, width, height });
const inPicture = ({ x, y, width, height }: Face, picture = WIDE) => ({
  x: (x / 100) * picture.width, y: (y / 100) * picture.height, width: (width / 100) * picture.width, height: (height / 100) * picture.height,
});
type Rect = ReturnType<typeof inPicture>;
/** How a face lies in a part of the picture. A hundredth of a pixel is not a cut. */
function place(one: Rect, crop: Rect): "in" | "out" | "cut" {
  const [left, top] = [one.x - crop.x, one.y - crop.y];
  const [right, bottom] = [crop.width - left - one.width, crop.height - top - one.height];
  if (Math.min(left, top, right, bottom) >= -0.01) return "in";
  return left >= crop.width - 0.01 || top >= crop.height - 0.01 || right >= crop.width - 0.01 || bottom >= crop.height - 0.01 ? "out" : "cut";
}
const front = (panes: Pane[]) => panes.filter(({ isBackdrop }) => !isBackdrop);
/** For every face, where it is seen. */
const seen = (faces: Face[], panes: Pane[], picture = WIDE) => faces.map((one) => front(panes).map(({ crop }) => place(inPicture(one, picture), crop)));
const all = (faces: Face[]) => ({ faces, show: "all" as const });

describe("people in a window", () => {
  const two = [face(14), face(70)];

  it("fills a high picture with one person, or with two whole people in halves", () => {
    const [alone, ...none] = framePeople(all([face(40)]), WIDE, TALL);
    expect(none).toEqual([]);
    expect(alone!.crop.height).toBe(1_080);
    expect(seen([face(40)], [alone!])).toEqual([["in"]]);

    const halves = framePeople(all(two), WIDE, TALL);
    expect(halves.map(({ box }) => [box.x, box.y, box.width, box.height])).toEqual([[0, 0, 1_080, 960], [0, 960, 1_080, 960]]);
    expect(seen(two, halves)).toEqual([["in", "out"], ["out", "in"]]);
  });

  it("shows two people together where both fit", () => {
    expect(framePeople(all(two), WIDE, WIDE)).toMatchObject([{ crop: { x: 0, y: 0, ...WIDE } }]);
    const close = [face(38), face(52)];
    const panes = framePeople(all(close), WIDE, TALL);
    expect(seen(close, panes)).toEqual([["in"], ["in"]]);
  });

  it("puts three in rows and four in a square", () => {
    const three = [face(5), face(44), face(82)];
    expect(seen(three, framePeople(all(three), WIDE, TALL))).toEqual([["in", "out", "out"], ["out", "in", "out"], ["out", "out", "in"]]);
    const four = [face(3, 25, 9, 18), face(30, 25, 9, 18), face(58, 25, 9, 18), face(86, 25, 9, 18)];
    const panes = framePeople(all(four), WIDE, TALL);
    expect(panes.map(({ box }) => [box.x, box.y])).toEqual([[0, 0], [540, 0], [0, 960], [540, 960]]);
    expect(seen(four, panes).flat().filter((one) => one === "in")).toHaveLength(4);
  });

  it("shows whom the user chose, and nobody else by half", () => {
    const [right, ...none] = framePeople({ faces: two, show: 1 }, WIDE, TALL);
    expect(none).toEqual([]);
    expect(seen(two, [right!])).toEqual([["out"], ["in"]]);
    expect(framePeople({ faces: two, show: "whole" }, WIDE, TALL)).toMatchObject([{ crop: { x: 0, y: 0, ...WIDE } }, { isBackdrop: true }]);
  });

  it("shows the whole picture if nobody was found or no crop is right", () => {
    for (const faces of [[], [face(5, 10, 60, 80)]]) {
      const panes = framePeople(all(faces), WIDE, TALL);
      expect(panes).toMatchObject([{ crop: { x: 0, y: 0, ...WIDE } }, { isBackdrop: true }]);
      expect(panes[0]!.box).toMatchObject({ x: 0, width: 1_080, height: 607.5 });
    }
  });

  it("leaves a video alone that has the shape of its window", () => {
    expect(framePeople(all([face(30, 60, 40, 20)]), TALL, TALL, { top: 0.66, bottom: 0.77 })).toMatchObject([{ crop: { x: 0, y: 0, ...TALL } }]);
  });

  it("makes room for the caption, and keeps it off every face", () => {
    const strip = { top: 0.665, bottom: 0.775 };
    const panes = framePeople(all(two), WIDE, TALL, strip);
    for (const { box, crop } of front(panes)) {
      for (const one of two.map((person) => inPicture(person)).filter((person) => place(person, crop) === "in")) {
        const scale = box.height / crop.height;
        const top = box.y + (one.y - crop.y) * scale;
        expect(top + one.height * scale <= strip.top * 1_920 + 0.1 || top >= strip.bottom * 1_920 - 0.1).toBe(true);
      }
    }
  });

  it("never cuts a face, wherever the people sit and whatever the window is", () => {
    let seed = 7;
    const random = (from: number, to: number) => from + ((seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647) * (to - from);
    const counts = new Map<number, number>();
    // Collected, because thousands of separate checks take seconds.
    const wrong: unknown[] = [];
    for (let round = 0; round < 1_500; round += 1) {
      const picture = round % 3 === 0 ? TALL : WIDE;
      const faces = Array.from({ length: 1 + (round % 4) }, () => face(random(0, 80), random(0, 60), random(4, 20), random(8, 36))).sort((a, b) => a.x - b.x);
      const window = { width: random(250, 1_920), height: random(250, 1_920) };
      const strip = round % 2 === 0 ? { top: 0.66, bottom: 0.78 } : null;
      const panes = framePeople(all(faces), picture, window, strip);
      counts.set(front(panes).length, (counts.get(front(panes).length) ?? 0) + 1);
      const note = (problem: string) => wrong.push({ problem, faces, window, strip });
      for (const pane of front(panes)) {
        for (const zoom of [1, 1.08]) {
          const crop = zoomInto(pane, zoom);
          if (Math.abs(crop.width / crop.height - pane.box.width / pane.box.height) > 0.001) note("stretched");
          if (Math.min(crop.x, crop.y, picture.width - crop.x - crop.width, picture.height - crop.y - crop.height) < -0.01) note("empty edge");
          if (faces.some((one) => place(inPicture(one, picture), crop) === "cut")) note("cut");
        }
      }
      if (!seen(faces, panes, picture).every((places) => places.includes("in"))) note("missing");
    }
    expect(wrong).toEqual([]);
    expect(counts.get(1)).toBeGreaterThan(100);
    expect(counts.get(2)).toBeGreaterThan(50);
  });
});

it("finds the faces that an edge cuts in a finished edit", () => {
  const spoken = normalizeWords(Array.from({ length: 8 }, (_, i) => ({ text: `word${i}`, startMs: i * 500, endMs: i * 500 + 400, confidence: 0.9, isFiller: false })), 4_000);
  if (!spoken.ok) throw new Error("words");
  const edit = (faces: Face[]) => compileInitialEdl(spoken.words, { sourceDurationMs: 4_000, silences: [] }, "gentle", { format: "vertical", picture: WIDE, shots: [{ startMs: 0, endMs: 4_000, faces }] });
  expect(countCutFaces(edit([face(14), face(70)]))).toBe(0);
  expect(countCutFaces(edit([face(44)]))).toBe(0);
  // A face that nothing can show whole: it lies across the edge of the footage.
  expect(countCutFaces(edit([face(94, 25, 12, 24)]))).toBeGreaterThan(100);
  expect(countCutFaces({ ...edit([face(44)]), views: [] })).toBe(0);
});

describe("the film of a podcast", () => {
  // One person, then both, then the other one, as three cameras see them.
  const shots: SeenShot[] = [
    { startMs: 0, endMs: 4_000, faces: [face(44, 20, 14, 30)] },
    { startMs: 4_000, endMs: 9_000, faces: [face(14), face(70)] },
    { startMs: 9_000, endMs: 12_000, faces: [face(40, 20, 14, 30)] },
  ];
  const heard = normalizeWords(Array.from({ length: 30 }, (_, i) => ({ text: `word${i}`, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false })), 12_000);
  if (!heard.ok) throw new Error(heard.error.message);
  const analysis = { sourceDurationMs: 12_000, silences: [] };
  const edit = (format: "vertical" | "horizontal", layout: string | null): EdlV1 => {
    const initial = compileInitialEdl(heard.words, analysis, "tight", { format, picture: WIDE, shots });
    if (!layout) return initial;
    const [first, last, word] = [initial.words[5]!.id, initial.words[25]!.id, initial.words[7]!.id];
    const scene = {
      firstWordId: first, lastWordId: last, purpose: "Show it", layout, framing: { move: "punch_in", wordId: word }, heading: null, reveals: [], returnsTo: null,
      elements: [layout === "speaker" ? { kind: "takeaway", version: 1, wordIds: [word] } : { kind: "paper_stack", version: 1 }],
    };
    const result = applyPatch(initial, { summary: "x", operations: [{ op: "add_scene", scene }] } as never, analysis, "r", { requestedBy: "director" });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result.edl;
  };
  const cases = (["vertical", "horizontal"] as const).flatMap((format) => [null, "speaker", "split", "corner", "band"].map((layout) => ({ format, layout })));

  it.each(cases)("cuts no face in any frame, $format with $layout", ({ format, layout }) => {
    const edl = edit(format, layout);
    const film = planFilm(edl, getShots(edl));
    for (let frame = 0; frame < 360; frame += 1) {
      const { window, takes } = film.takesAt(frame);
      const { faces } = shots[frame < 120 ? 0 : frame < 270 ? 1 : 2]!;
      const shown = takes.filter(({ isBackdrop }) => !isBackdrop).map(({ box, scale, x, y }) => {
        expect(Math.min(box.x, box.y, window.width - box.x - box.width, window.height - box.y - box.height)).toBeGreaterThan(-0.01);
        const crop = { x: -x / scale, y: -y / scale, width: box.width / scale, height: box.height / scale };
        return faces.map((one) => place(inPicture(one), crop));
      });
      expect(shown.flat(), String(frame)).not.toContain("cut");
      faces.forEach((_, index) => expect(shown.some((places) => places[index] === "in"), String(frame)).toBe(true));
    }
  });

  it("has a further video exactly where more than one picture is shown", () => {
    for (const { format, layout } of cases) {
      const edl = edit(format, layout);
      const film = planFilm(edl, getShots(edl));
      const layers = film.furtherReels();
      for (let frame = 0; frame < 360; frame += 1) {
        for (let layer = 0; layer < film.takesAt(frame).takes.length - 1; layer += 1) {
          const reel = layers[layer]?.find(({ outputStartFrame, length }) => frame >= outputStartFrame && frame < outputStartFrame + length);
          // Nothing is cut out here, so both clocks agree.
          expect(reel?.sourceStartFrame, `${format} ${layout} ${frame}`).toBe(reel?.outputStartFrame ?? "missing");
        }
      }
    }
    const { views: _, ...old } = edit("vertical", null);
    expect(planFilm(old, getShots(old)).furtherReels()).toEqual([]);
  });

  it("follows the choice of the user from cut to cut", () => {
    const base = edit("vertical", null);
    const change = (viewIds: string[], show: "all" | "whole" | number, requestedBy: "user" | "director" = "user") =>
      applyPatch(base, { summary: "x", operations: [{ op: "set_view", viewIds, show }] }, analysis, "r", { requestedBy });
    expect(base.views!.map(({ id, show }) => [id, show])).toEqual([["view_0", "all"], ["view_4000", "all"], ["view_9000", "all"]]);
    const result = change(["view_4000"], 1);
    if (!result.ok) throw new Error(result.error.code);
    expect(result.edl).toEqual({ ...base, views: base.views!.map((view, index) => (index === 1 ? { ...view, show: 1 } : view)) });
    const film = planFilm(result.edl, getShots(result.edl));
    expect([100, 120, 269, 270].map((frame) => film.takesAt(frame).takes.length)).toEqual([1, 1, 1, 1]);
    expect(change(["view_0"], 1)).toMatchObject({ ok: false, error: { code: "unknown_view", reference: "view_0" } });
    expect(change(["view_1"], "all")).toMatchObject({ ok: false, error: { code: "unknown_view" } });
    expect(change(["view_0"], "whole", "director")).toMatchObject({ ok: false, error: { code: "not_allowed" } });
  });

  it("keeps the picture of an older edit as it was", () => {
    const { views: _, ...old } = edit("vertical", null);
    const { takes } = planFilm(old, getShots(old)).takesAt(50);
    expect(takes).toEqual([{ box: { x: 0, y: 0, ...TALL }, size: { width: STAGES.vertical.width, height: STAGES.vertical.height }, scale: 1, x: 0, y: 0, isBackdrop: false, people: null }]);
  });
});
