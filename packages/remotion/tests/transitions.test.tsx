// How a scene can begin: cut, fade, slide and zoom. SPEC.md §7.7.
import { applyPatch, compileInitialEdl, type EdlV1, normalizeWords, type SeenShot, type Style, StyleSchema, TRANSITIONS } from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { placeCaption } from "../src/captions/placement.ts";
import { countCutFaces } from "../src/face-check.ts";
import { getCaptionPages } from "../src/index.ts";
import { planFilm } from "../src/scenes/film.ts";
import { Graphics } from "../src/scenes/SceneLayer.tsx";
import { cameraAt, getShots, MOVE_FRAMES, movingInto, speakerPassage } from "../src/scenes/stage.ts";

// Outside a video it needs the browser. Only what it is given matters.
vi.mock("remotion", async (original) => ({
  ...(await original<typeof import("remotion")>()),
  Img: ({ src, style }: { src: string; style: object }) => <img src={src} style={style} />,
}));

const FORMATS = ["vertical", "horizontal"] as const;
const PICTURE = { width: 1_920, height: 1_080 };
const ASSET = "11111111-1111-4111-8111-111111111111";
const files = { [ASSET]: { url: "clip.jpg", width: 1_600, height: 900 } };

const count = 72;
const spoken = normalizeWords(Array.from({ length: count }, (_, i) => ({ text: `word${i}${i % 6 === 5 ? "." : ""}`, startMs: i * 300, endMs: i * 300 + 280, confidence: 1, isFiller: false })), count * 300);
if (!spoken.ok) throw new Error(spoken.error.message);
const analysis = { sourceDurationMs: count * 300, silences: [] };
/** One person near the left side, both, and one near the right side. */
const people: SeenShot[] = [
  { startMs: 0, endMs: 7_000, faces: [{ x: 4, y: 20, width: 13, height: 27 }] },
  { startMs: 7_000, endMs: 14_000, faces: [{ x: 14, y: 25, width: 12, height: 24 }, { x: 70, y: 25, width: 12, height: 24 }] },
  { startMs: 14_000, endMs: count * 300, faces: [{ x: 83, y: 12, width: 14, height: 30 }] },
];

/** Every way from one layout to another, with the speaker alone in between. */
const ORDER = ["split", "corner", null, "cover", "cover", "speaker", "graphic", "graphic", "band", null, "split", "speaker"] as const;
function build(format: (typeof FORMATS)[number], { style, isSeen = true, transition }: { style?: Style | undefined; isSeen?: boolean; transition?: string | null } = {}): EdlV1 {
  const base = compileInitialEdl(spoken.ok ? spoken.words : [], analysis, "gentle", { style, format, ...(isSeen ? { picture: PICTURE, shots: people } : {}) });
  const id = (index: number) => base.words[index]!.id;
  const operations = ORDER.flatMap((layout, index) => {
    if (!layout) return [];
    const at = index * 6;
    const element =
      layout === "speaker" ? { kind: "takeaway", version: 1, wordIds: [id(at + 1), id(at + 2)] }
      : layout === "cover" || layout === "band" ? { kind: "clip", version: 1, assetId: ASSET, treatment: "full" }
      : { kind: "list", version: 1, style: "bullets", rows: [{ wordIds: [id(at)], struck: false }, { wordIds: [id(at + 3)], struck: false }] };
    return [{
      op: "add_scene",
      scene: {
        firstWordId: id(at), lastWordId: id(at + 5), purpose: "Show it", layout, framing: { move: "push_in", wordId: null }, heading: null, elements: [element], reveals: [], returnsTo: null,
        ...(transition ? { transition } : {}),
      },
    }];
  });
  const result = applyPatch(base, { summary: "x", operations }, analysis, "r", { requestedBy: "director", assetIds: [ASSET] });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.edl;
}

const NAMED = ["fade", "slide", "zoom"] as const;
const CARDS = StyleSchema.parse({ id: "test", name: "Test", window: { edge: "soft" }, background: { pattern: "footage" }, graphics: { panel: { radius: 40, padding: 40 } } });
const cases = FORMATS.flatMap((format) => [undefined, CARDS].flatMap((style) => [true, false].map((isSeen) => ({ format, style, isSeen, look: `${style ? "cards on footage" : "paper"}${isSeen ? "" : ", faces unknown"}` }))));
const framesOf = (edl: EdlV1) => Array.from({ length: getShots(edl).at(-1)!.endFrame }, (_, frame) => frame);
const draw = (edl: EdlV1, frame: number, on: "paper" | "footage" = "paper") => renderToStaticMarkup(<Graphics on={on} shots={getShots(edl)} edl={edl} assets={files} frame={frame} />);

it("is one of four names, and stays out of a scene that has none", () => {
  const edl = build("vertical");
  expect(edl.scenes!.every((scene) => !("transition" in scene))).toBe(true);
  expect(build("vertical", { transition: "cut" }).scenes!.every(({ transition }) => transition === "cut")).toBe(true);
  expect(() => build("vertical", { transition: "star_wipe" })).toThrow("invalid_patch");
});

describe.each(cases)("in a $format video, $look", ({ format, style, isSeen }) => {
  const usual = build(format, { style, isSeen });

  it.each(TRANSITIONS)("a %s ends where the usual move ends", (transition) => {
    const edl = build(format, { style, isSeen, transition });
    const [shots, before] = [getShots(edl), getShots(usual)];
    const [film, old] = [planFilm(edl, shots), planFilm(usual, before)];
    let settled = 0;
    for (const frame of framesOf(edl)) {
      if (movingInto(shots, frame).isMoving || movingInto(before, frame).isMoving) continue;
      settled += 1;
      expect(cameraAt(shots, frame)).toEqual(cameraAt(before, frame));
      expect(film.takesAt(frame)).toEqual(old.takesAt(frame));
    }
    expect(settled).toBeGreaterThan(450);
    // Not one word comes at another time, and none is written twice or lost.
    const said = (of: EdlV1) => getCaptionPages(of).map(({ startFrame, words }) => [startFrame, ...words.map(({ text }) => text)]);
    expect(said(edl)).toEqual(said(usual));
  });

  it.each(NAMED)("a %s never cuts a face, at a window or at the edge of the picture", (transition) => {
    const edl = build(format, { style, isSeen, transition });
    const shots = getShots(edl);
    const { width } = shots.stage;
    const film = planFilm(edl, shots);
    let seen = 0;
    for (const frame of framesOf(edl).filter((one) => speakerPassage(shots, one))) {
      seen += 1;
      const { window, takes } = film.takesAt(frame);
      for (const { people, isBackdrop } of takes) {
        if (!people || isBackdrop) continue;
        expect(window.x + people.x, String(frame)).toBeGreaterThanOrEqual(-1);
        expect(window.x + people.x + people.width, String(frame)).toBeLessThanOrEqual(width + 1);
      }
      // The window keeps its size, so nothing in it is squeezed or cropped anew.
      const { index, since } = movingInto(shots, frame);
      const sizes = [cameraAt(shots, since - 1).window, shots.stage.layouts[shots[index]!.layout].speaker].map((box) => [box.width, box.height]);
      expect(sizes).toContainEqual([window.width, window.height]);
    }
    expect(seen).toBeGreaterThan(30);
    expect(countCutFaces(edl)).toBe(0);
  });

  it.each(NAMED)("a %s shows the page, never nothing, where the speaker fades", (transition) => {
    const edl = build(format, { style, isSeen, transition });
    const shots = getShots(edl);
    const film = planFilm(edl, shots);
    for (const frame of framesOf(edl)) {
      const { window, opacity } = cameraAt(shots, frame);
      expect(opacity).toBeGreaterThanOrEqual(0);
      if (opacity === 1 && window.width >= shots.stage.width) continue;
      // A page of footage is another picture of the same video.
      if (style) expect(film.pageAt(frame), String(frame)).not.toBeNull();
      else expect(draw(edl, frame), String(frame)).not.toBe("");
    }
  });
});

it("cuts on the first word, with nothing in between", () => {
  const edl = build("vertical", { transition: "cut" });
  const shots = getShots(edl);
  shots.forEach((shot, index) => {
    if (index === 0 || !shot.scene) return;
    const before = shots[index - 1]!;
    expect(cameraAt(shots, shot.startFrame - 1).window).toEqual(shots.stage.layouts[before.layout].speaker);
    expect(cameraAt(shots, shot.startFrame).window).toEqual(shots.stage.layouts[shot.layout].speaker);
    // The old graphic is gone with the cut.
    if (before.scene) expect(draw(edl, shot.startFrame)).not.toBe(draw(edl, shot.startFrame - 1));
    if (before.scene && before.layout !== "cover") expect(draw(edl, shot.startFrame)).not.toContain(edl.words.find(({ id }) => id === before.scene!.firstWordId)!.text);
  });
});

it("lets the old picture go before the new one comes, and is done two frames after the word", () => {
  const edl = build("vertical", { transition: "fade" });
  const shots = getShots(edl);
  const split = shots.find(({ layout, startFrame }) => layout === "split" && startFrame > 0)!;
  const opacities = Array.from({ length: MOVE_FRAMES + 2 }, (_, step) => cameraAt(shots, split.startFrame - 8 + step).opacity);
  expect(opacities.map((one) => Math.round(one * 100) / 100)).toEqual([1, 0.8, 0.6, 0.4, 0.2, 0, 0.49, 0.78, 0.94, 0.99, 1, 1]);
  const slid = build("vertical", { transition: "slide" });
  const film = planFilm(slid, getShots(slid));
  const at = (frame: number) => film.takesAt(split.startFrame + frame).window.x;
  const place = shots.stage.layouts.split.speaker.x;
  // Out to the left, and in from the right.
  expect(at(-4)).toBeLessThan(0);
  expect([at(-2) > at(-1), at(-1) > at(1), at(1) > place]).toEqual([true, true, true]);
  expect(at(2)).toBe(place);
});

it("moves the graphics with it, and leaves the captions alone", () => {
  for (const [name, mark] of [["slide", "translateX("], ["zoom", "scale(1.0"]] as const) {
    const edl = build("vertical", { transition: name });
    const shots = getShots(edl);
    const graphic = shots.findLast(({ layout }) => layout === "graphic")!;
    expect(draw(edl, graphic.startFrame).split("transform-origin")[0], name).toContain(mark);
    expect(draw(edl, graphic.startFrame + 6)).not.toContain("transform-origin");
    for (const page of getCaptionPages(edl)) {
      const places = new Set(Array.from({ length: page.endFrame - page.startFrame }, (_, i) => placeCaption(shots, page.startFrame + i, edl.captionStyle, page.endFrame - 1).center));
      expect(places.size).toBe(1);
    }
  }
});
