// Chapters, clips that share the picture, a page of footage and a soft window.
import { applyPatch, compileInitialEdl, type EdlV1, FORMATS, normalizeWords, type SeenShot, sceneStatus, type Style, StyleSchema } from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { takeawayWords } from "../src/captions/phrases.ts";
import { placeCaption } from "../src/captions/placement.ts";
import type { AssetFiles } from "../src/index.ts";
import { chaptersIn, writeCount } from "../src/scenes/chapters.ts";
import { labelMiddle } from "../src/scenes/Clip.tsx";
import { planFilm } from "../src/scenes/film.ts";
import { Graphics } from "../src/scenes/SceneLayer.tsx";
import { softEdge } from "../src/scenes/SpeakerLayer.tsx";
import { placeStack } from "../src/scenes/stack.ts";
import { cameraAt, getShots, STAGES, stageOf } from "../src/scenes/stage.ts";
import { findStyleProblems } from "../src/style-check.ts";
import { contrast, groundsOf, paint, themeIn, themeOfTiles } from "../src/theme.ts";
import { planLines } from "../src/typeset.ts";

// Outside a video these need the browser. Only what they are given matters.
vi.mock("remotion", async (original) => ({
  ...(await original<typeof import("remotion")>()),
  Img: ({ src, style }: { src: string; style: object }) => <img src={src} style={style} />,
}));

const text =
  "Step one is notice the noise. First you stop, then you listen, then you write. Step two, guard your sleep. Sleep, morning light and hard work change everything. The fifth step is rest more often. That is all I have to say today.";
let at = 0;
const heard = normalizeWords(text.split(" ").map((word) => ({ text: word, startMs: at, endMs: (at += 400), confidence: 1, isFiller: false })), at);
if (!heard.ok) throw new Error(heard.error.message);
const analysis = { sourceDurationMs: at, silences: [] };
const PICTURE = { width: 1_920, height: 1_080 };
/** One person at the left, and then another at the right edge. */
const people: SeenShot[] = [
  { startMs: 0, endMs: 6_000, faces: [{ x: 22, y: 20, width: 13, height: 27 }] },
  { startMs: 6_000, endMs: at, faces: [{ x: 80, y: 12, width: 15, height: 30 }] },
];
const assets = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string];
const files: AssetFiles = Object.fromEntries(assets.map((id, index) => [id, { url: `${index}.jpg`, width: 1_600, height: 900 }]));

const styleOf = (changes: object) => StyleSchema.parse({ id: "test", name: "Test", ...changes });
const FOOTAGE = styleOf({ colors: { paper: "#36312D", grid: "#36312D", sheet: "#423C37", line: "#6A625C", ink: "#FFFFFF", muted: "#D2CBC4", accent: "#F26B47", bar: "#B9B1AA" }, background: { pattern: "footage" }, graphics: { chapter: "stays", heading: "title" } });
const SOFT = styleOf({ window: { edge: "soft" }, layouts: { horizontal: { split: { speaker: [0, 0, 56, 80], graphic: [57, 9, 95.5, 79], caption: { center: 89.5, height: 160 } } } } });

const wordsIn = (edl: EdlV1) => (says: string) => {
  const words = says.split(" ");
  const from = edl.words.findIndex((_, index) => words.every((word, offset) => edl.words[index + offset]?.text === word));
  return edl.words.slice(from, from + words.length).map(({ id }) => id);
};
type Part = [first: string, last: string, layout: string, elements: (id: (says: string) => string[]) => object[], reveals?: string[]];
function build(style: Style | undefined, format: "vertical" | "horizontal", parts: readonly Part[]): EdlV1 {
  const base = compileInitialEdl(heard.ok ? heard.words : [], analysis, "gentle", { style, format, picture: PICTURE, shots: people });
  const id = wordsIn(base);
  const operations = parts.map(([first, last, layout, elements, reveals = []]) => ({
    op: "add_scene",
    scene: {
      firstWordId: id(first)[0], lastWordId: id(last).at(-1), purpose: "Show it", layout, framing: { move: "hold", wordId: null }, heading: null, returnsTo: null,
      elements: elements(id).map((element) => ({ version: 1, ...element })), reveals: reveals.map((word, element) => ({ element, part: 0, wordId: id(word)[0], sound: null })),
    },
  }));
  const result = applyPatch(base, { summary: "x", operations } as never, analysis, "r", { requestedBy: "director", assetIds: assets });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.edl;
}
const chapter = (says: string, unit: string | null = "step") => (id: (says: string) => string[]) => [{ kind: "chapter", unit, wordIds: id(says) }];
const steps = (id: (says: string) => string[]) => [{ kind: "steps", form: "chain", rows: [{ wordIds: id("you stop,") }, { wordIds: id("you listen,") }] }];
const clip = (index: number, says?: string) => (id: (says: string) => string[]) => ({ kind: "clip", assetId: assets[index]!, treatment: "full", ...(says ? { labelWordIds: id(says) } : {}) });
const three = (id: (says: string) => string[]) => [clip(0, "Sleep,")(id), clip(1, "morning light")(id), clip(2, "hard work")(id)];

const PARTS: Part[] = [
  ["Step one", "the noise.", "graphic", chapter("notice the noise.")],
  ["First you", "you write.", "graphic", steps],
  ["Step two,", "your sleep.", "graphic", chapter("guard your sleep.")],
  ["Sleep, morning", "change everything.", "cover", three, ["Sleep,", "morning light", "hard work"]],
  ["The fifth", "more often.", "graphic", chapter("rest more often.")],
];
const statesOf = (edl: EdlV1) => [...sceneStatus(edl).values()].map((state) => (state.active ? state : null)!);
const draw = (edl: EdlV1, frame: number) => renderToStaticMarkup(<Graphics on="paper" shots={getShots(edl)} edl={edl} frame={frame} assets={files} />);

describe("chapters", () => {
  const edl = build(FOOTAGE, "horizontal", PARTS);

  it("are counted by the app, and a number that is spoken goes first", () => {
    expect(chaptersIn(getShots(edl), edl.words).map((one) => [writeCount(one), one.count])).toEqual([["Step 1", 5], ["Step 2", 5], ["Step 5", 5]]);
    // Without the first, nobody calls the second one "Step 1" while the speaker says two.
    const later = build(FOOTAGE, "horizontal", PARTS.slice(2));
    expect(chaptersIn(getShots(later), later.words).map(writeCount)).toEqual(["Step 2", "Step 5"]);
    const plain = build(FOOTAGE, "horizontal", [["Step one", "the noise.", "graphic", chapter("notice the noise.", null)]]);
    expect(chaptersIn(getShots(plain), plain.words).map(writeCount)).toEqual([""]);
  });

  it("write each word as it is said, in place of the caption", () => {
    const [first] = statesOf(edl);
    const end = draw(edl, first!.endFrame - 12);
    expect(end).toContain("Step 1");
    expect(end.match(/opacity:1;[^>]*>(Notice|the|noise)</g)).toHaveLength(3);
    expect(draw(edl, 40).match(/opacity:0;[^>]*>(Notice|the|noise)</g)).toHaveLength(2);
    const id = wordsIn(edl);
    expect(takeawayWords(edl)).toEqual(new Set([...id("notice the noise."), ...id("guard your sleep."), ...id("Sleep, morning light"), ...id("hard work"), ...id("rest more often.")]));
  });

  it("stay over the graphics that follow, if the style wants it", () => {
    const { startFrame } = statesOf(edl)[1]!;
    expect(draw(edl, startFrame + 40)).toContain("Notice the noise");
    const usual = build(undefined, "horizontal", PARTS);
    expect(draw(usual, startFrame + 40)).not.toContain("Notice the noise");
  });
});

describe.each(["vertical", "horizontal"] as const)("clips that share a %s picture", (format) => {
  it("make room for each other, and leave no empty place", () => {
    const stage = STAGES[format];
    const { width, height } = stage;
    const isHigh = height > width;
    for (const arrived of [[1, 0, 0], [1, 0.4, 0], [1, 1, 0], [1, 1, 0.7], [1, 1, 1]]) {
      const boxes = placeStack(arrived, stage);
      expect(boxes.reduce((sum, box) => sum + box.width * box.height, 0)).toBeCloseTo(width * height, 3);
      boxes.slice(1).forEach((box, index) => expect(isHigh ? box.y : box.x).toBeCloseTo(isHigh ? boxes[index]!.y + boxes[index]!.height : boxes[index]!.x + boxes[index]!.width, 6));
    }
    const cards = placeStack([1, 1], stageOf(FORMATS[format], styleOf({ graphics: { clips: "cards" } })));
    expect(isHigh ? cards[1]!.y - cards[0]!.height : cards[1]!.x - cards[0]!.width).toBeCloseTo(26, 6);
  });

  it("come on their words, each with its own", () => {
    const edl = build(undefined, format, PARTS);
    const { startFrame, endFrame, revealFrames } = statesOf(edl)[3]!;
    const shown = (frame: number) => [0, 1, 2].filter((index) => draw(edl, frame).includes(`${index}.jpg`));
    expect(shown(startFrame + 3)).toEqual([0]);
    expect(shown(revealFrames[1]! + 2)).toEqual([0, 1]);
    expect(shown(endFrame - 10)).toEqual([0, 1, 2]);
    expect(draw(edl, endFrame - 10)).toMatch(/Hard.*work/);
  });
});

it("keeps the words on a clip away from the caption", () => {
  const box = { x: 0, y: 1_280, width: 1_080, height: 640 };
  const caption = { top: 1_270, bottom: 1_560 };
  const at = labelMiddle(box, 140, caption);
  expect(at - 70).toBeGreaterThanOrEqual(caption.bottom);
  expect(at + 70).toBeLessThanOrEqual(box.y + box.height);
  expect(labelMiddle(box, 140, null)).toBe(1_600);
});

describe("a page of the speaker's own shot", () => {
  const edl = build(FOOTAGE, "vertical", PARTS);
  const shots = getShots(edl);
  const film = planFilm(edl, shots);

  it("blurs the speaker where they are, and plays wherever it is seen", () => {
    const reels = film.pageReels();
    const last = statesOf(edl).at(-1)!.endFrame;
    for (let frame = 0; frame < last + 40; frame += 1) {
      const { window, opacity } = cameraAt(shots, frame);
      const isSeen = opacity < 1 || window.width < shots.stage.width;
      const reel = reels.find(({ outputStartFrame, length }) => frame >= outputStartFrame && frame < outputStartFrame + length);
      expect(film.pageAt(frame) !== null, String(frame)).toBe(isSeen);
      if (isSeen) expect(reel?.sourceStartFrame, String(frame)).toBe(reel?.outputStartFrame ?? "missing");
    }
    // On the way back only its opacity changes, so the picture does not jump.
    const [before, after] = [film.takesAt(last), film.takesAt(last + 30)];
    expect(before.opacity).toBeLessThan(1);
    expect(before.window).toEqual(after.window);
    expect(before.takes.map(({ x, y }) => [x, y])).toEqual(after.takes.map(({ x, y }) => [x, y]));
  });

  it("puts captions on the page, and has nothing in other styles", () => {
    const { startFrame } = statesOf(edl)[1]!;
    expect(placeCaption(shots, startFrame + 20, edl.captionStyle).surface).toBe("paper");
    const usual = build(undefined, "vertical", PARTS);
    expect(planFilm(usual, getShots(usual)).pageReels()).toEqual([]);
  });

  it("counts as the lightest thing it can become, for whatever was filmed", () => {
    expect(findStyleProblems(FOOTAGE)).toEqual([]);
    const { footage } = groundsOf(FOOTAGE);
    expect(contrast("#FFFFFF", footage!)).toBeGreaterThan(7);
    const pale = styleOf({ ...FOOTAGE, colors: { ...FOOTAGE.colors, paper: "#8A8A8A" } });
    expect(findStyleProblems(pale)).toContainEqual(expect.stringMatching(/^colors: ink on footage/));
  });
});

describe("a soft window", () => {
  const stage = { width: 1_920, height: 1_080 };
  const window = { x: 0, y: 0, width: 1_000, height: 800 };
  const stops = (mask: string) => [...mask.matchAll(/calc\(100% - ([\d.]+)px\)/g)].map((match) => Number(match[1]));

  it("fades only into the page, and never over a face", () => {
    const { maskImage } = softEdge(window, stage, [{ x: 300, y: 100, width: 300, height: 400 }]);
    expect([Math.max(...stops(String(maskImage)).slice(0, 5)), Math.max(...stops(String(maskImage)).slice(5))]).toEqual([300, 176]);
    const near = softEdge(window, stage, [{ x: 600, y: 100, width: 360, height: 690 }]);
    expect([Math.max(...stops(String(near.maskImage)).slice(0, 5)), Math.max(...stops(String(near.maskImage)).slice(5))]).toEqual([40, 10]);
    expect(softEdge({ ...window, ...stage }, stage, [])).toEqual({});
    // Nobody knows where the face is, so only the edge fades.
    expect(Math.max(...stops(String(softEdge(window, stage, []).maskImage)))).toBeCloseTo(70, 5);
  });

  it("knows the face in every frame of the way", () => {
    const edl = build(SOFT, "horizontal", [["First you", "you write.", "split", steps]]);
    const film = planFilm(edl, getShots(edl));
    for (let frame = 0; frame < 420; frame += 1) {
      const { window: now, takes } = film.takesAt(frame);
      for (const { people: seen, isBackdrop } of takes) {
        if (isBackdrop) continue;
        expect(seen, String(frame)).not.toBeNull();
        expect(Math.min(seen!.x, seen!.y, now.width - seen!.x - seen!.width, now.height - seen!.y - seen!.height), String(frame)).toBeGreaterThan(-0.5);
      }
    }
  });
});

describe("the colors and letters of a style", () => {
  it("can be others on a sheet than on the page", () => {
    const theme = styleOf({ graphics: { panel: { layouts: ["split"] }, onSheet: { ink: "#111111", sheet: "#FFFBEF" } }, colors: { ink: "#FFFFFF", paper: "#101010" } });
    expect(themeIn(theme, "split").colors).toMatchObject({ ink: "#111111", paper: "#101010" });
    expect(themeIn(theme, "graphic")).toMatchObject({ colors: { ink: "#FFFFFF" }, graphics: { panel: null } });
    expect(themeOfTiles(themeIn(theme, "graphic")).colors.ink).toBe("#111111");
    expect(findStyleProblems(theme)).toContainEqual(expect.stringMatching(/^graphics\.onSheet: ink on paper/));
  });

  it("shine only in the accent of the style", () => {
    const gold = styleOf({ colors: { accent: "#A8691A", shine: "#F8DE9A" } });
    expect(paint("#A8691A", gold)).toMatchObject({ color: "transparent", backgroundClip: "text" });
    expect(paint("#00FF00", gold)).toEqual({ color: "#00FF00" });
    expect(paint("#D9480F", styleOf({}))).toEqual({ color: "#D9480F" });
  });

  it("are measured as they are drawn", () => {
    const words = [{ text: "every", emphasis: "none" as const }, { text: "promise", emphasis: "accent" as const }];
    const space = { fontSize: 90, width: 560, height: 2_000, uppercase: false };
    const usual = planLines(words, space);
    expect(planLines(words, { ...space, focus: { as: "usual", scale: 1, uppercase: false } })).toEqual(usual);
    expect(planLines(words, { ...space, focus: { as: "text", scale: 1.8, uppercase: true } }).scale).toBeLessThan(usual.scale);
  });
});
