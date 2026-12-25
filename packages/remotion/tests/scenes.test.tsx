// The hand-made invoice edit, frame by frame. SPEC.md §§7.6, 7.7 and 7.9.
import { applyPatch, compileInitialEdl, type EdlOperation, type EdlV1, EdlV1Schema, sceneStatus } from "@reelchemy/edl";
import { type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OffthreadVideo } from "remotion";
import { describe, expect, it } from "vitest";
import legacy from "../../../tests/fixtures/legacy-edl.json" with { type: "json" };
import { operations } from "../../../tests/fixtures/invoice-edit.ts";
import { decisions, DURATION_MS, idsOf, phrases, words } from "../../../tests/fixtures/invoices.ts";
import { Caption } from "../src/captions/CaptionLayer.tsx";
import { placeCaption } from "../src/captions/placement.ts";
import { Cues } from "../src/Cues.tsx";
import { canWrite } from "../src/fonts.ts";
import { getCaptionPages, pageAt, TalkingHeadComp, usesDesignFonts } from "../src/index.ts";
import { textWidth } from "../src/measure.ts";
import { countTo, writeFigure } from "../src/scenes/figures.ts";
import { Graphics } from "../src/scenes/SceneLayer.tsx";
import { arrive, type Box, cameraAt, getShots, placePicture, STAGES, surfaceAt } from "../src/scenes/stage.ts";
import { contrast, ORIGINAL, textColors } from "../src/theme.ts";
import { planLines } from "../src/typeset.ts";

const { accent: ACCENT, ink: INK, paper: PAPER } = ORIGINAL.colors;
const { width: WIDTH, height: HEIGHT, layouts: LAYOUTS } = STAGES.vertical;

// The pauses between the phrases, as the detector hears them.
const silences = phrases.slice(1).map(({ startMs }, i) => ({ startMs: phrases[i]!.startMs + phrases[i]!.wordEndsMs.at(-1)!, endMs: startMs }));
const analysis = { sourceDurationMs: DURATION_MS, silences };
const change = (edl: EdlV1, ...changes: EdlOperation[]) => {
  const result = applyPatch(edl, { summary: "test", operations: changes }, analysis, "r", { requestedBy: "director" });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.edl;
};
const initial = compileInitialEdl(words, analysis);
const edl = change(initial, ...operations);
const shots = getShots(edl);
const [opening, stack, chart, closing] = shots.filter(({ scene }) => scene);
const last = shots.at(-1)!.endFrame - 1;
const frames = Array.from({ length: last + 1 }, (_, frame) => frame);

const drawPaper = (frame: number, of = edl) =>
  renderToStaticMarkup(<Graphics on="paper" shots={getShots(of)} edl={of} frame={frame} />);
/** What can be read. Words that are still to come hold their place unseen. */
const textOf = (html: string) => html.replace(/<span[^>]*opacity:0;[^>]*>[^<]*/g, "").replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");
const drawCaption = (frame: number, of = edl) => {
  const page = pageAt(getCaptionPages(of), frame);
  if (!page) return "";
  const placement = placeCaption(getShots(of), frame, of.captionStyle);
  return renderToStaticMarkup(<Caption page={page} frame={frame} style={of.captionStyle} stage={STAGES.vertical} placement={placement} />);
};
const spoken = (of: EdlV1) => getCaptionPages(of).map((page) => page.words.map(({ text }) => text).join(" "));

describe("phrases", () => {
  it("keep figures, focus and sentences together", () => {
    expect(spoken(edl)).toEqual([
      "Invoices ate my evenings.",
      "Every single week.",
      "it took me",
      "forty minutes per batch.",
      "Now it takes",
      "ten minutes.",
      "That's thirty minutes saved.",
      "I got",
      "my evenings back.",
    ]);
  });

  it.each([1, 2, 3, 4, 5])("never part a figure from its unit, with %d words", (wordsPerLine) => {
    const of = change(edl, { op: "update_caption_style", patch: { wordsPerLine } });
    const pages = getCaptionPages(of);
    for (const { wordIds } of Object.values(decisions.facts)) {
      expect(pages.filter((page) => page.words.some(({ id }) => wordIds.includes(id)))).toHaveLength(1);
    }
    const heard = pages.flatMap((page) => page.words.map(({ id }) => id));
    expect(heard).toEqual(words.map(({ id }) => id).filter((id) => !decisions.remove.includes(id)));
    for (const page of pages) {
      const runs = page.words.filter(({ emphasis }, i) => emphasis !== "none" && (page.words[i - 1]?.emphasis ?? "none") === "none");
      expect(runs.length).toBeLessThanOrEqual(1);
      if (page.words.length > wordsPerLine) expect(page.words.every(({ emphasis }) => emphasis !== "none") || page.words.length === 2).toBe(true);
    }
  });

  it("break nowhere else than the others do in old projects", () => {
    const old = legacy as EdlV1;
    expect(getCaptionPages(old).every((page) => page.tied === undefined)).toBe(true);
  });

  it("leave before the picture moves over them", () => {
    for (const page of getCaptionPages(edl)) {
      const next = shots.find(({ startFrame }) => startFrame >= page.endFrame);
      const heardUntil = page.words.at(-1)!.startFrame;
      if (next && page.endFrame > next.startFrame - 7) expect(page.endFrame - heardUntil).toBeLessThan(20);
    }
  });
});

describe("the lettering", () => {
  const layoutOf = (html: string) => html.replace(/(opacity|transform|background-color|box-shadow|color|text-shadow|stroke-dashoffset):?[^;"]*[;"]/g, "").replace(/<svg.*?<\/svg>/g, "");

  it("never moves a word while its phrase is on screen", () => {
    for (const page of getCaptionPages(edl)) {
      const looks = new Set<string>();
      for (let frame = page.startFrame; frame < page.endFrame; frame += 1) looks.add(layoutOf(drawCaption(frame)));
      expect(looks.size).toBe(1);
    }
    // It draws every frame, which takes seconds on a busy computer.
  }, 30_000);

  it("writes by hand only where the font can, and never slants", () => {
    expect([canWrite("evenings."), canWrite("вечера"), canWrite("शामें"), canWrite("40"), canWrite("café शाम")]).toEqual([true, true, false, false, false]);
    const hindi = change(initial, { op: "update_word_text", wordId: idsOf(0)[3]!, text: "शामें" }, { op: "set_word_lettering", wordIds: idsOf(0, 2), lettering: "script" });
    const html = drawCaption(30, hindi);
    const wordAt = (text: string) => html.split("<span").find((part) => part.includes(`>${text}`))!;
    expect(wordAt("my")).toContain("font-family:&#x27;ReelChemy Script&#x27;");
    expect(wordAt("शामें")).toContain("font-family:&#x27;ReelChemy Sans&#x27;");
    expect(wordAt("शामें")).toContain(`color:${hindi.captionStyle.highlightColor}`);
    expect(html).not.toMatch(/italic|skew|oblique/);
  });

  it("sets the change of face on its own line, and shrinks what is too wide", () => {
    const of = (...texts: string[]) => texts.map((text) => ({ text, emphasis: "none" as const }));
    const space = { fontSize: 84, width: 931, height: 420, uppercase: false };
    const written = [...of("Invoices", "ate"), { text: "my", emphasis: "hook" as const, lettering: "script" as const }, { text: "evenings", emphasis: "hook" as const, lettering: "script" as const }];
    expect(planLines(written, space)).toEqual({ secondLineAt: 2, scale: 1 });
    expect(planLines(of("Yes"), space)).toEqual({ secondLineAt: null, scale: 1 });
    const long = planLines(of("Donaudampfschifffahrtsgesellschaft"), space);
    expect(long.scale * textWidth("Donaudampfschifffahrtsgesellschaft", "sans") * 84 * 1.25).toBeCloseTo(931);
  });

  it("is readable on paper, whatever the user chose for footage", () => {
    for (const [textColor, highlightColor] of [["#FFFFFF", "#F5A742"], ["#FFFF00", "#FFFFFF"], ["#112233", "#1D4ED8"]] as const) {
      const { text, focus } = textColors({ textColor, highlightColor }, "paper");
      expect(contrast(text, PAPER)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(focus, PAPER)).toBeGreaterThanOrEqual(3);
      expect(textColors({ textColor, highlightColor }, "footage")).toEqual({ text: textColor, focus: highlightColor });
    }
  });
});

describe.each(Object.values(STAGES))("the layouts of a $format video", (stage) => {
  const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
  const percent = (value: number) => (value / 100) * stage.height;

  it("never put a graphic, the speaker and a caption in one place", () => {
    for (const [name, { speaker, graphic, caption }] of Object.entries(stage.layouts)) {
      expect(graphic.x + graphic.width, name).toBeLessThanOrEqual(stage.width);
      expect(graphic.y + graphic.height, name).toBeLessThanOrEqual(stage.height);
      if (name !== "speaker" && name !== "cover") expect(apart(graphic, speaker), name).toBe(true);
      if (!caption) continue;
      const line = { x: 0, width: stage.width, y: percent(caption.center) - caption.height / 2, height: caption.height };
      expect(line.y + line.height, name).toBeLessThanOrEqual(stage.height);
      expect(apart(line, graphic), name).toBe(true);
      expect(apart(line, speaker), name).toBe(true);
    }
  });

  it("fill the picture in a band, with the caption on the speaker", () => {
    const { bandArea, bandCaption, layouts, width, height } = stage;
    expect(apart(bandArea, layouts.band.speaker)).toBe(true);
    expect(bandArea.width * bandArea.height + layouts.band.speaker.width * layouts.band.speaker.height).toBeCloseTo(width * height);
    expect((bandCaption.left / 100) * width).toBeGreaterThanOrEqual(layouts.band.speaker.x);
  });

  it("have room for a card away from the caption", () => {
    for (const captionY of [50, 70, 72, 76, 80, 85]) {
      const card = stage.cardArea(captionY);
      expect(card.y > percent(captionY) || card.y + card.height < percent(captionY - 8), String(captionY)).toBe(true);
    }
  });
});

describe("the speaker", () => {
  it("fills the picture, sits in a window, hides and comes back", () => {
    const at = (frame: number) => cameraAt(shots, frame).window;
    expect(at(30)).toEqual(LAYOUTS.speaker.speaker);
    expect(at(stack!.startFrame + 5)).toEqual(LAYOUTS.split.speaker);
    expect(at(chart!.startFrame + 5).y).toBeGreaterThan(HEIGHT);
    expect(at(closing!.startFrame + 5)).toEqual(LAYOUTS.speaker.speaker);
  });

  it("changes layout in 10 frames and never jumps", () => {
    for (const { startFrame } of [stack!, chart!, closing!]) {
      const moving = frames.filter((frame) => Math.abs(frame - startFrame) < 25 && cameraAt(shots, frame).window.y !== cameraAt(shots, frame - 1).window.y);
      expect(moving.length).toBeGreaterThanOrEqual(8);
      expect(moving.length).toBeLessThanOrEqual(12);
    }
    for (const frame of frames.slice(1)) {
      const [before, now] = [cameraAt(shots, frame - 1), cameraAt(shots, frame)];
      expect(Math.abs(now.window.y - before.window.y)).toBeLessThan(500);
      expect(Math.abs(now.zoom - before.zoom)).toBeLessThan(0.05);
    }
  });

  it("is clear of the caption when the first word of a scene is said", () => {
    for (const { startFrame } of [stack!, chart!]) {
      const placement = placeCaption(shots, startFrame, edl.captionStyle);
      expect(placement.surface).toBe("paper");
      expect(surfaceAt(cameraAt(shots, startFrame), WIDTH / 2, (placement.center / 100) * HEIGHT + 80)).toBe("paper");
    }
  });

  it("is pushed in by 5 % and punched in by 8 % at the word", () => {
    const zoom = (frame: number) => cameraAt(shots, frame).zoom;
    expect(zoom(opening!.framingFrame)).toBe(1);
    // The next move starts before the end, and takes the zoom back.
    expect(Math.max(...frames.slice(0, opening!.endFrame).map(zoom))).toBeGreaterThan(1.02);
    expect(zoom(closing!.framingFrame - 1)).toBe(1);
    expect(zoom(closing!.framingFrame)).toBeGreaterThan(1);
    expect(zoom(closing!.framingFrame + 5)).toBeCloseTo(1.08);
    expect(zoom(last)).toBeCloseTo(1.08);
  });

  it("fills its window at every frame, wherever the focus is", () => {
    for (const focus of [undefined, { x: 0, y: 0 }, { x: 100, y: 100 }, { x: 50, y: 35 }]) {
      for (const frame of frames) {
        const camera = cameraAt(shots, frame);
        const { x, y, scale } = placePicture(camera, STAGES.vertical, focus);
        expect(Math.max(x, y)).toBeLessThanOrEqual(0);
        expect(x + WIDTH * scale).toBeGreaterThanOrEqual(camera.window.width - 0.001);
        expect(y + HEIGHT * scale).toBeGreaterThanOrEqual(camera.window.height - 0.001);
      }
    }
  });

  it("keeps the same video elements with and without scenes", () => {
    const videos = (of: EdlV1) => {
      const found: string[] = [];
      const walk = (node: unknown, path: string) => {
        if (Array.isArray(node)) return node.forEach((child, i) => walk(child, `${path}/${(child as ReactElement)?.key ?? i}`));
        const element = node as ReactElement<{ children?: unknown }> | null;
        if (!element?.props) return;
        if (element.type === OffthreadVideo) found.push(path);
        walk(element.props.children, `${path}>`);
      };
      walk(TalkingHeadComp({ edl: of, videoUrl: "v", audioUrl: "a" }), "");
      return found;
    };
    const { scenes: _, facts: __, ...plain } = edl;
    expect(videos(edl)).toEqual(videos(plain));
    expect(videos(edl).length).toBeGreaterThan(3);
  });
});

describe("the graphics", () => {
  it("show each figure from its word on, and not before", () => {
    const [forty, ten, thirty] = chart!.revealFrames as [number, number, number];
    expect(textOf(drawPaper(forty - 1))).toBe("|TIME PER BATCH|");
    expect(textOf(drawPaper(ten - 1))).toContain("40 min");
    expect(drawPaper(ten - 1)).not.toContain(`background-color:${ACCENT}`);
    expect(drawPaper(ten)).toContain(`background-color:${ACCENT}`);
    expect(textOf(drawPaper(thirty - 1))).toContain("10 min");
    expect(textOf(drawPaper(thirty - 1))).not.toContain("30 min");
    expect(textOf(drawPaper(thirty))).toContain("30 min");
    expect(textOf(drawPaper(chart!.endFrame - 8))).toContain("saved.");
  });

  it("draw the bars on one scale from zero", () => {
    const html = drawPaper(chart!.revealFrames[2]! + 5);
    const bars = [...html.matchAll(/width:([\d.]+)px;height:[\d.]+px;border-radius:[\d.]+px;background-color:(#\w+)/g)].map(([, width, color]) => [Number(width), color]);
    expect(bars.map(([, color]) => color)).toEqual([INK, ACCENT]);
    expect((bars[1]![0] as number) / (bars[0]![0] as number)).toBeCloseTo(10 / 40, 6);
  });

  it("hold still for at least 12 frames before they leave", () => {
    for (const { endFrame } of [stack!, chart!]) {
      const settled = drawPaper(endFrame - 12);
      for (let frame = endFrame - 11; frame < endFrame - 7; frame += 1) expect(drawPaper(frame)).toBe(settled);
    }
    expect(arrive(100, 100, 16, 105)).toBe(1);
    expect(arrive(99, 100, 16, 105)).toBe(0);
  });

  it("are the same whichever frame was drawn before", () => {
    const some = frames.filter((frame) => frame % 7 === 0);
    const forwards = some.map((frame) => drawPaper(frame) + drawCaption(frame));
    const backwards = some.toReversed().map((frame) => drawPaper(frame) + drawCaption(frame)).toReversed();
    expect(backwards).toEqual(forwards);
  });

  it("disappear, with their sound, when a word they need is cut, and return", () => {
    const cut: EdlOperation = { op: "toggle_words_deleted", wordIds: [decisions.facts.after.wordIds[0]!], deleted: true };
    const without = change(edl, cut);
    expect([...sceneStatus(without).values()].map(({ active }) => active)).toEqual([true, true, false, true]);
    const texts = Array.from({ length: getShots(without).at(-1)!.endFrame }, (_, frame) => textOf(drawPaper(frame, without)));
    expect(texts.some((text) => text.includes("min"))).toBe(false);
    expect(soundsOf(without)).toHaveLength(1);
    expect(soundsOf(change(without, { ...cut, deleted: false }))).toEqual(soundsOf(edl));
  });

  it("come back as they were left", () => {
    const chartScene = (operations[6] as { scene: Record<string, unknown> }).scene;
    const again = change(initial, ...operations.slice(0, 6), {
      op: "add_scene",
      scene: { ...chartScene, heading: null, elements: [{ kind: "paper_stack", version: 1 }], reveals: [], returnsTo: "op:5" } as never,
    });
    const status = [...sceneStatus(again).values()].at(-1)!;
    if (!status.active) throw new Error("inactive");
    // Fanned out at once, with its ring.
    expect(drawPaper(status.startFrame + 2, again)).toContain('stroke-dashoffset="0"');
  });

  it("are absent from projects without scenes, which need no bundled font", () => {
    const old = legacy as EdlV1;
    expect(EdlV1Schema.parse(old)).toEqual(old);
    expect(drawPaper(10, old)).toBe("");
    expect(usesDesignFonts(old)).toBe(false);
    expect(usesDesignFonts(edl)).toBe(true);
  });
});

/** [first frame, file, volume] of every sound. */
function soundsOf(of: EdlV1) {
  const { children } = (Cues({ edl: of }) as ReactElement<{ children: unknown[] }>).props;
  return (children.flat() as (ReactElement<{ from: number; children: ReactElement<{ src: string; volume: number }> }> | null)[]).flatMap((cue) =>
    cue ? [[cue.props.from, cue.props.children.props.src, cue.props.children.props.volume]] : [],
  );
}

describe("sounds", () => {
  it("mark the reveals, quietly, and leave other cues as they are", () => {
    const of = change(edl, { op: "add_sfx", sfx: { type: "whoosh", anchorWordId: idsOf(6)[0]!, volume: 0.8 } });
    expect(soundsOf(of)).toEqual([
      [closing!.startFrame, "/sfx/whoosh.wav", 0.8],
      [stack!.startFrame, "/sfx/thud.wav", 0.35],
      [chart!.revealFrames[1], "/sfx/pop.wav", 0.35],
      [chart!.revealFrames[2], "/sfx/ding.wav", 0.35],
    ]);
  });
});

describe("figures", () => {
  it.each([
    [40, "minute", "40 min"], [1, "hour", "1 hour"], [3, "hour", "3 hours"], [1_200, "dollar", "$1,200"], [79, "percent", "79%"],
    [4, "time", "4×"], [1_280_000, "view", "1.28M views"], [1_284_567, "view", "1,284,567 views"], [0.5, "kilogram", "0.5 kg"],
    [2, "person", "2 people"], [5, "company", "5 companies"], [500, "rupee", "₹500"], [6, "box", "6 boxes"],
  ])("writes %d %s as %s", (value, unit, text) => expect(writeFigure(value, unit)).toBe(text));

  it("counts up to exactly the value", () => {
    expect([0, 0.5, 0.999, 1].map((share) => countTo(40, share))).toEqual([0, 20, 40, 40]);
    expect(countTo(0.33, 1)).toBe(0.33);
    expect(countTo(1.25, 0.5)).toBe(0.63);
  });
});
