import {
  type CaptionPreset,
  CaptionPresetSchema,
  CaptionStyleSchema,
  compileInitialEdl,
  type EdlV1,
  type WordToken,
} from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Caption } from "../src/captions/CaptionLayer.tsx";
import { readableOn } from "../src/captions/HighlightBox.tsx";
import { getCaptionPages, pageAt, stageOf } from "../src/index.ts";

type Word = [text: string, startMs: number, endMs: number, changes?: Partial<WordToken>];
type Options = Partial<EdlV1["captionStyle"]> & { keeps?: [number, number][] };

const toEdl = (words: Word[], { keeps = [[0, 10_000]], ...style }: Options = {}) => {
  const base = compileInitialEdl([], { sourceDurationMs: 60_000, silences: [] });
  return {
    ...base,
    captionStyle: { ...CaptionStyleSchema.parse({}), ...style },
    keepSegments: keeps.map(([startMs, endMs]) => ({ id: `seg_${startMs}`, startMs, endMs })),
    words: words.map(([text, startMs, endMs, changes], i): WordToken => ({
      id: `w_${i}`,
      text,
      startMs,
      endMs,
      confidence: 1,
      timing: "measured",
      isFiller: false,
      deleted: false,
      emphasis: "none",
      ...changes,
    })),
  };
};
/** [first frame, end frame, words] of every page. */
const summary = (edl: EdlV1) =>
  getCaptionPages(edl).map((p) => [p.startFrame, p.endFrame, p.words.map((w) => w.text).join(" ")]);

/** The words on screen at a frame, each with its own markup. */
function drawnAt(edl: EdlV1, frame: number) {
  const page = pageAt(getCaptionPages(edl), frame);
  if (!page) return null;
  const html = renderToStaticMarkup(
    <Caption page={page} frame={frame} style={edl.captionStyle} stage={stageOf(edl.meta)} />,
  );
  const parts = html.split(/(?=<span style="font-size)/).slice(1);
  return {
    html,
    text: html.replace(/<[^>]*>/g, ""),
    words: parts.map((part) => ({
      text: part.replace(/<[^>]*>/g, "").trim(),
      html: part,
      color: /[;"]color:([^;"]+)/.exec(part)?.[1],
      box: /background-color:([^;"]+)/.exec(part)?.[1],
      size: /font-size:([^;"]+)/.exec(part)?.[1],
    })),
  };
}

// 200 ms per word, back to back: a word starts every 6 frames.
const run = (texts: string[], from = 0): Word[] =>
  texts.map((text, i) => [text, from + i * 200, from + (i + 1) * 200]);

describe("pages", () => {
  it("holds wordsPerLine words", () => {
    const words = run(["a", "b", "c", "d", "e"]);
    expect(summary(toEdl(words))).toEqual([[0, 18, "a b c"], [18, 45, "d e"]]);
    expect(summary(toEdl(words, { wordsPerLine: 1 }))).toHaveLength(5);
    expect(summary(toEdl(words, { wordsPerLine: 5 }))).toEqual([[0, 45, "a b c d e"]]);
  });

  it("breaks at a cut and never stays on screen past it", () => {
    const words: Word[] = [...run(["a", "b"]), ...run(["c", "d"], 1_000)];
    const edl = toEdl(words, { keeps: [[0, 500], [1_000, 1_400]] });
    expect(summary(edl)).toEqual([[0, 15, "a b"], [15, 27, "c d"]]);
  });

  it("does not break where a cut removes no frame", () => {
    const edl = toEdl(run(["a", "b", "c"]), { keeps: [[0, 210], [220, 1_000]] });
    expect(summary(edl).map(([, , text]) => text)).toEqual(["a b c"]);
  });

  it("skips deleted and cut words without leaving a gap in the line", () => {
    const words = run(["a", "um", "b", "gone", "c"]);
    words[1]![3] = { deleted: true, isFiller: true };
    const edl = toEdl(words, { keeps: [[0, 200], [400, 600], [800, 1_000]] });
    expect(summary(edl).map(([, , text]) => text)).toEqual(["a", "b", "c"]);
  });

  it("hides a page half a second after its last word", () => {
    const edl = toEdl([["a", 0, 200], ["b", 3_000, 3_200]], { wordsPerLine: 1 });
    expect(summary(edl)).toEqual([[0, 21, "a"], [90, 111, "b"]]);
    expect(drawnAt(edl, 20)?.text).toBe("a");
    expect(drawnAt(edl, 21)).toBeNull();
    expect(drawnAt(edl, 89)).toBeNull();
    expect(drawnAt(edl, 90)?.text).toBe("b");
  });

  it("shows nothing without words", () => {
    expect(getCaptionPages(toEdl([]))).toEqual([]);
  });
});

const TEXT = "#112233";
const HIGHLIGHT = "#FACC15";
const colors = { textColor: TEXT, highlightColor: HIGHLIGHT };

describe("the spoken word", () => {
  it.each([["bold-pop", "color"], ["highlight-box", "box"]] as const)(
    "is highlighted from its first frame by %s",
    (preset, mark) => {
      const edl = toEdl(run(["one", "two", "three"]), { preset, ...colors });
      const lit = (frame: number) =>
        drawnAt(edl, frame)!.words.filter((w) => w[mark] === HIGHLIGHT).map((w) => w.text);
      expect([0, 5, 6, 11, 12, 30].map(lit)).toEqual([
        ["one"], ["one"], ["two"], ["two"], ["three"], ["three"],
      ]);
    },
  );

  it("brightens in minimal-clean without using the highlight color", () => {
    const edl = toEdl(run(["one", "two"]), { preset: "minimal-clean", ...colors });
    const drawn = drawnAt(edl, 0)!;
    expect(drawn.words.map((w) => /opacity:([\d.]+)/.exec(w.html)?.[1])).toEqual(["1", "0.6"]);
    expect(drawnAt(edl, 6)!.words.every((w) => w.html.includes("opacity:1"))).toBe(true);
    expect(drawn.html).not.toContain(HIGHLIGHT);
  });

  it("keeps the text on the highlight box readable", () => {
    expect(["#FACC15", "#FFFFFF", "#1D4ED8", "#000000"].map(readableOn)).toEqual([
      "#000000", "#000000", "#FFFFFF", "#FFFFFF",
    ]);
  });
});

describe.each(CaptionPresetSchema.options)("%s", (preset: CaptionPreset) => {
  it("colors emphasized words and enlarges only the hook", () => {
    const words = run(["hook", "plain", "accent", "spoken"]);
    words[0]![3] = { emphasis: "hook" };
    words[2]![3] = { emphasis: "accent" };
    const edl = toEdl(words, { preset, wordsPerLine: 4, ...colors });
    // Signature shows one focus at a time, so there they are on two pages.
    const drawn = (i: number) => drawnAt(edl, preset === "signature" ? i * 6 : 18)!.words.find(({ text }) => text === words[i]![0]);
    const [hook, plain, accent] = [drawn(0), drawn(1), drawn(2)];
    expect([hook?.color, plain?.color, accent?.color]).toEqual([HIGHLIGHT, TEXT, HIGHLIGHT]);
    expect([hook?.size, plain?.size, accent?.size]).toEqual(["1.25em", "1em", "1em"]);
  });

  it("keeps every script whole, in order and separated by spaces", () => {
    const texts = ["Hello", "नमस्ते", "தமிழ்", "తెలుగు", "क्षेत्र!"];
    const edl = toEdl(run(texts), { preset, wordsPerLine: 5 });
    for (const frame of [0, 6, 12, 18, 24]) {
      const drawn = drawnAt(edl, frame)!;
      expect(drawn.text).toBe(texts.join(" "));
      // One element per word, so no letter is ever split from its marks.
      expect(drawn.words.map((w) => w.text)).toEqual(texts);
    }
  });

  it("follows position, size and case, and leaves the saved text alone", () => {
    const edl = toEdl(run(["Hello"]), { preset, positionY: 30, fontSize: 80 });
    const { html } = drawnAt(edl, 0)!;
    expect(html).toContain("top:30%");
    expect(html).toContain("font-size:80px");
    expect(html).toContain("text-transform:uppercase");
    expect(html).toContain("Hello");
    const lower = toEdl(run(["Hello"]), { preset, uppercase: false });
    expect(drawnAt(lower, 0)!.html).toContain("text-transform:none");
  });

  it("escapes text that looks like markup", () => {
    const { html } = drawnAt(toEdl(run(["<img>"]), { preset }), 0)!;
    expect(html).toContain("&lt;img&gt;");
  });
});
