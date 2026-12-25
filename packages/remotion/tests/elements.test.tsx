// The elements of the default style: evidence, figures, lists, cards, clips.
import { applyPatch, compileInitialEdl, type EdlV1, normalizeWords, placeWords, sceneStatus } from "@reelchemy/edl";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Img, OffthreadVideo, Sequence } from "remotion";
import { describe, expect, it, vi } from "vitest";
import { placeCaption } from "../src/captions/placement.ts";
import { type AssetFiles, getCaptionPages, pageAt } from "../src/index.ts";
import { Clip } from "../src/scenes/Clip.tsx";
import { placeOf } from "../src/scenes/Evidence.tsx";
import { captionArea, Graphics } from "../src/scenes/SceneLayer.tsx";
import { cameraAt, getShots, type Shot, STAGES } from "../src/scenes/stage.ts";
import { ORIGINAL } from "../src/theme.ts";

const { accent: ACCENT, marker: HIGHLIGHT } = ORIGINAL.colors;
const { width: WIDTH, height: HEIGHT, layouts: LAYOUTS, bandArea: BAND_AREA } = STAGES.vertical;

// Outside a video these need the browser. Only what they are given matters.
vi.mock("remotion", async (original) => ({
  ...(await original<typeof import("remotion")>()),
  Img: ({ src, style }: { src: string; style: object }) => <img src={src} style={style} />,
}));

const text = "Last June I had 500K followers. Today it is one million. Only 23 percent finish. Sleep more, scroll less, and write daily. A man runs at dawn. I am Alex Demo. Follow for more.";
let at = 0;
const heard = normalizeWords(
  text.split(" ").map((word) => ({ text: word, startMs: at, endMs: (at += 400), confidence: 1, isFiller: false })),
  at,
);
if (!heard.ok) throw new Error(heard.error.message);
const analysis = { sourceDurationMs: at, silences: [] };
const base = compileInitialEdl(heard.words, analysis);
/** The IDs of the words that say this. */
const id = (says: string) => {
  const words = says.split(" ");
  const from = base.words.findIndex((_, index) => words.every((word, offset) => base.words[index + offset]?.text === word));
  return base.words.slice(from, from + words.length).map((word) => word.id);
};
const [before, after, film] = ["1", "2", "3"].map((digit) => `${digit.repeat(8)}-1111-4111-8111-111111111111`) as [string, string, string];
const files: AssetFiles = {
  [before]: { url: "before.png", width: 1_170, height: 2_100 },
  [after]: { url: "after.png", width: 1_170, height: 2_100 },
  [film]: { url: "film.mp4", width: 1_920, height: 1_080, durationMs: 1_000 },
};

function show(first: string, last: string, layout: string, element: object, reveals: [part: number, word: string][] = []): EdlV1 {
  const result = applyPatch(
    base,
    {
      summary: "test",
      operations: [
        {
          op: "add_scene",
          scene: {
            firstWordId: id(first)[0], lastWordId: id(last).at(-1), purpose: "Show it", layout, framing: { move: "hold", wordId: null }, heading: null,
            elements: [{ version: 1, ...element }], reveals: reveals.map(([part, word]) => ({ element: 0, part, wordId: id(word)[0], sound: null })), returnsTo: null,
          },
        },
      ],
    } as never,
    analysis,
    "r",
    { requestedBy: "director", assetIds: [before, after, film] },
  );
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.edl;
}
const stateOf = (edl: EdlV1) => {
  const [state] = sceneStatus(edl).values();
  if (!state?.active) throw new Error(state?.reason);
  return state;
};
const draw = (edl: EdlV1, frame: number, on: "paper" | "footage" = "paper") =>
  renderToStaticMarkup(<Graphics on={on} shots={getShots(edl)} edl={edl} frame={frame} assets={files} />);

describe("evidence", () => {
  const spot = { region: { x: 53, y: 11, width: 21, height: 7 }, as: "circle" };
  const edl = show("Last", "one million.", "corner", { kind: "evidence", pictures: [{ assetId: before, mark: spot }, { assetId: after, mark: { ...spot, as: "highlight" } }] }, [
    [0, "Last"], [2, "500K"], [1, "Today"], [3, "one"],
  ]);
  const [first, circled, second, marked] = stateOf(edl).revealFrames as [number, number, number, number];
  const sizeOf = (html: string, file: string) => Number(new RegExp(`${file}[^>]*scale\\(([\\d.]+)\\)`).exec(html)?.[1]);

  it("shows each picture and each mark on its word, not before", () => {
    expect(draw(edl, circled - 1)).toContain("before.png");
    expect(draw(edl, circled - 1)).not.toContain("after.png");
    expect(draw(edl, second)).toContain("after.png");
    // Nothing is marked before it is named.
    expect(draw(edl, circled)).not.toContain("stroke-dashoffset");
    expect(draw(edl, circled + 20)).toContain('stroke-dashoffset="0"');
    expect(draw(edl, marked - 1)).toMatch(new RegExp(`width:0;[^"]*background-color:${HIGHLIGHT}`));
  });

  it("comes closer to a spot that would be too small to read, and steps aside for the next picture", () => {
    const whole = sizeOf(draw(edl, first + 14), "before.png");
    const close = sizeOf(draw(edl, second - 1), "before.png");
    expect(close).toBeGreaterThan(whole * 1.4);
    const html = draw(edl, stateOf(edl).endFrame - 12);
    expect(sizeOf(html, "before.png")).toBeLessThan(close);
    expect(sizeOf(html, "after.png")).toBeGreaterThan(sizeOf(html, "before.png"));
  });

  it("keeps every place inside its area and apart from the others", () => {
    const area = LAYOUTS.corner.graphic;
    for (const isWide of [true, false]) {
      for (const newest of [0, 1, 2, 3]) {
        const places = Array.from({ length: newest + 1 }, (_, index) => placeOf(index, newest, area, isWide));
        for (const [index, place] of places.entries()) {
          expect(place.x).toBeGreaterThanOrEqual(area.x - 0.01);
          expect(place.x + place.width).toBeLessThanOrEqual(area.x + area.width + 0.01);
          expect(place.y + place.height).toBeLessThanOrEqual(area.y + area.height + 0.01);
          for (const other of places.slice(index + 1)) {
            const isApart = place.x + place.width <= other.x || place.y + place.height <= other.y;
            expect(isApart).toBe(true);
          }
        }
      }
    }
  });
});

describe("a figure", () => {
  it("counts up to what was said, with as many squares", () => {
    const edl = show("Only", "finish.", "split", { kind: "figure", factId: `fact_${id("23")[0]}`, grid: true, labelWordIds: id("finish.") }, [[0, "23"]]);
    const { revealFrames, endFrame } = stateOf(edl);
    const before = draw(edl, revealFrames[0]! - 1);
    expect(before).toMatch(/white-space:nowrap;opacity:0"/);
    expect(before).not.toContain(`fill="${ACCENT}"`);
    const html = draw(edl, endFrame - 9);
    expect(html).toContain("23%");
    expect(html).toContain("Finish<");
    expect(html.match(new RegExp(`<rect[^>]*fill="${ACCENT}"`, "g"))).toHaveLength(23);
  });

  it("has squares only for a share of a hundred", () => {
    expect(() => show("Last", "followers.", "split", { kind: "figure", factId: `fact_${id("500K")[0]}`, grid: true, labelWordIds: null })).toThrow("not_a_share");
  });
});

describe("a list", () => {
  it("fills each row when it is said, and crosses out what is rejected", () => {
    const rows = [["Sleep more,", false], ["scroll less,", true], ["write daily.", false]].map(([says, struck]) => ({ wordIds: id(says as string), struck }));
    const edl = show("Sleep", "daily.", "corner", { kind: "list", style: "numbers", rows });
    const { startFrame } = stateOf(edl);
    expect(draw(edl, startFrame + 1)).toContain("Sleep more");
    expect(draw(edl, startFrame + 1)).not.toContain("Scroll less");
    expect(draw(edl, startFrame + 26)).toContain("Scroll less");
    expect(draw(edl, startFrame + 26)).not.toContain("Write daily");
  });
});

describe("a card", () => {
  it("lies on the speaker, away from the caption", () => {
    const edl = show("I am", "Demo.", "speaker", { kind: "card", role: "name", wordIds: id("Alex Demo."), detailWordIds: null });
    const { startFrame } = stateOf(edl);
    expect(draw(edl, startFrame + 12)).toBe("");
    const topOf = (of: EdlV1) => Number(/top:([\d.]+)px/.exec(draw(of, startFrame + 12, "footage"))?.[1]) / HEIGHT;
    expect(draw(edl, startFrame + 12, "footage")).toContain("Alex Demo");
    expect(topOf(edl)).toBeGreaterThan(0.8);
    expect(topOf({ ...edl, captionStyle: { ...edl.captionStyle, positionY: 85 } })).toBeLessThan(0.2);
  });
});

describe("a clip", () => {
  type Node = ReactElement<Record<string, unknown>>;
  const find = (node: unknown, type: unknown): Node[] => {
    if (Array.isArray(node)) return node.flatMap((child) => find(child, type));
    const element = node as Node | null;
    if (!element?.props) return [];
    const inner = typeof element.type === "function" && element.type !== type && element.type.name === "Film" ? (element.type as (props: object) => unknown)(element.props) : element.props.children;
    return [...(element.type === type ? [element] : []), ...find(inner, type)];
  };
  const clipOf = (assetId: string, box = BAND_AREA) =>
    Clip({ element: { kind: "clip", version: 1, assetId, treatment: "full" }, file: files[assetId], box, frame: 130, startFrame: 100, endFrame: 190, isReturning: false, accent: ACCENT, theme: ORIGINAL });

  it("fills the scene with silent film, from its start again if it is short", () => {
    const parts = find(clipOf(film), Sequence).map(({ props }) => [props.from, props.durationInFrames]);
    expect(parts).toEqual([[100, 29], [129, 29], [158, 29], [187, 29]]);
    for (const { props } of find(clipOf(film), OffthreadVideo)) expect(props.muted).toBe(true);
    expect(find(clipOf(after), OffthreadVideo)).toEqual([]);
    expect(find(clipOf(after), Img)).toHaveLength(1);
    expect(clipOf("missing")).toBeNull();
  });

  it("leaves no gap to the speaker below it, and keeps captions off the face", () => {
    expect(BAND_AREA).toEqual({ x: 0, y: 0, width: WIDTH, height: LAYOUTS.band.speaker.y });
    const edl = show("A man", "dawn.", "band", { kind: "clip", assetId: film, treatment: "full" });
    const placement = placeCaption(getShots(edl), stateOf(edl).startFrame + 20, edl.captionStyle);
    expect(placement).toMatchObject({ center: 84, surface: "footage" });
    // The phrase before it is low for as long as it shows, and earlier ones are not.
    const { startFrame } = stateOf(edl);
    const placeOfPage = (from: number) => placeCaption(getShots(edl), from, edl.captionStyle, startFrame - 1).center;
    expect([startFrame - 30, startFrame - 8, startFrame - 1].map(placeOfPage)).toEqual([84, 84, 84]);
    expect(placeCaption(getShots(edl), startFrame - 30, edl.captionStyle).center).toBe(edl.captionStyle.positionY);
  });
});

describe.each(Object.values(STAGES))("captions before a band in a $format video", (stage) => {
  it("stay readable on the paper of the scene before", () => {
    const [paper, , rest] = getShots(show("Sleep more,", "write daily.", "graphic", { kind: "clip", assetId: film, treatment: "photo" }));
    const all: Shot[] = [{ ...paper!, layout: "graphic", startFrame: 0, endFrame: 60 }, { ...rest!, layout: "band", startFrame: 60, endFrame: 120 }];
    const shots = Object.assign(all, { stage });
    expect(placeCaption(shots, 30, base.captionStyle, 59)).toMatchObject({ surface: "paper", center: stage.layouts.graphic.caption!.center });
    expect(placeCaption(shots, 60, base.captionStyle, 80)).toMatchObject({ surface: "footage", left: stage.bandCaption.left });
  });
});

describe("a takeaway beside the speaker", () => {
  const edl = show("Sleep more,", "write daily.", "speaker", { kind: "takeaway", wordIds: id("scroll less,") });
  const shots = getShots(edl);
  const startOf = (says: string) => placeWords(edl).find(({ word }) => word.id === id(says)[0])!.startFrame;
  const draw = (frame: number) => renderToStaticMarkup(<Graphics on="footage" shots={shots} edl={edl} frame={frame} />);

  it("takes the place of the caption, so nothing is written twice", () => {
    const pages = getCaptionPages(edl);
    const said = pages.flatMap(({ words }) => words.map(({ id: one }) => one));
    expect(said).toEqual(base.words.map((word) => word.id).filter((one) => !id("scroll less,").includes(one)));
    const [from, until] = [startOf("scroll less,"), startOf("and write")];
    for (let frame = from; frame < until; frame += 1) {
      expect(pageAt(pages, frame)).toBeUndefined();
      expect(draw(frame)).toContain("scroll");
    }
    const { height } = captionArea(edl.captionStyle, STAGES.vertical);
    expect(draw(from)).toContain(`top:${captionArea(edl.captionStyle, STAGES.vertical).y + height / 2}px`);
  });

  it("is gone when the next caption comes", () => {
    expect(draw(startOf("and write"))).not.toContain("scroll");
    expect(pageAt(getCaptionPages(edl), startOf("and write"))?.words[0]?.text).toBe("and");
  });
});

describe("the page behind the speaker", () => {
  it("is never empty when the scene opens on footage", () => {
    const edl = show("A man", "at dawn.", "band", { kind: "clip", assetId: after, treatment: "full" }, [[0, "A man"]]);
    const shots = getShots(edl);
    const { startFrame } = shots.find(({ scene }) => scene)!;
    for (let frame = startFrame - 7; frame <= startFrame; frame += 1) {
      const html = renderToStaticMarkup(<Graphics on="paper" shots={shots} edl={edl} assets={files} frame={frame} />);
      expect(html).toContain("overflow:hidden");
      expect(html).not.toContain("inset(0 ");
    }
    expect(renderToStaticMarkup(<Graphics on="paper" shots={shots} edl={edl} assets={files} frame={startFrame - 8} />)).toBe("");
  });

  it("is drawn wherever the speaker does not cover it, also after a very short shot", () => {
    const [split, , rest] = getShots(show("Sleep more,", "write daily.", "split", { kind: "clip", assetId: film, treatment: "photo" }));
    const first = { ...split!, startFrame: 0, endFrame: 60, layout: "split" as const };
    const short = { ...rest!, scene: null, layout: "speaker" as const, startFrame: 60, endFrame: 62, framingFrame: 60 };
    const all: Shot[] = [first, short, { ...short, startFrame: 62, endFrame: 120, framingFrame: 62 }];
    const shots = Object.assign(all, { stage: STAGES.vertical });
    for (let frame = 0; frame < 120; frame += 1) {
      const { window } = cameraAt(shots, frame);
      const html = renderToStaticMarkup(<Graphics on="paper" shots={shots} edl={base} frame={frame} />);
      if (window.width < WIDTH || window.height < HEIGHT) expect(html, String(frame)).not.toBe("");
    }
  });
});
