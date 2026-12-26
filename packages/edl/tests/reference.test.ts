// What code measures in a reference video (SPEC.md §6.10), with drawn lines
// instead of a picture.
import { describe, expect, it } from "vitest";
import {
  findCaptions, measureReference, ORIGINAL_STYLE, pickReferenceFrames, ReferenceMeasuresSchema, type SeenLine, shotsBetween, styleGuide, type TextSample, widthOf, withMeasures,
} from "../src/index.ts";

const said = "Invoices ate my evenings every single week and it took me forty minutes per batch until I found a much better way to handle all of these papers".split(" ");
const heard = said.map((text, index) => ({ text, startMs: index * 400, endMs: index * 400 + 380 }));
const durationMs = said.length * 400;

/** A line as print finds it, with letters of 1.5 percent. */
function lineOf(texts: string[], y = 70): SeenLine {
  const widths = texts.map(widthOf);
  const letter = 1.5;
  const width = (widths.reduce((sum, value) => sum + value, 0) + 0.55 * (widths.length - 1)) * letter;
  let x = 50 - width / 2;
  const [start, gaps] = [x, [] as SeenLine["gaps"]];
  for (const value of widths.slice(0, -1)) {
    gaps.push({ x: x + value * letter, width: 0.55 * letter });
    x += (value + 0.55) * letter;
  }
  return { y, height: 2, x: start, width, gaps };
}
/** Captions with so many words, twice in a second. */
const captioned = (perLine: number, more: SeenLine[] = []): TextSample[] =>
  Array.from({ length: Math.floor(durationMs / 500) }, (_, index) => {
    const ms = index * 500;
    const first = Math.floor(Math.floor(ms / 400) / perLine) * perLine;
    return { ms, lines: [lineOf(said.slice(first, first + perLine)), ...more] };
  });

describe("captions in the picture", () => {
  it.each([1, 2, 3, 4])("counts %i words in a line and finds their place", (perLine) => {
    const { measures } = findCaptions(captioned(perLine), heard);
    expect(measures).toMatchObject({ lines: 1, center: 71, letterHeight: 2 });
    expect(Math.abs(measures!.wordsPerLine - perLine)).toBeLessThan(0.5);
  });

  it("does not take print for captions that does not follow the speech", () => {
    const always = (lines: SeenLine[]) => captioned(1).map(({ ms }) => ({ ms, lines }));
    expect(findCaptions(always([lineOf(["evenings", "every"])]), heard).measures).toBeNull();
    expect(findCaptions(always([]), heard).measures).toBeNull();
    // The speech is needed to know.
    expect(findCaptions(captioned(3), []).measures).toBeNull();
  });
});

describe("the measures", () => {
  const people = (faces: number) => [{ startMs: 0, endMs: durationMs, faces: Array(faces).fill({}) }];
  const measure = (changes: Partial<Parameters<typeof measureReference>[0]> = {}) =>
    measureReference({ durationMs, picture: { width: 1_080, height: 1_920 }, cutsMs: [], people: people(1), samples: captioned(3), words: heard, ...changes }).measures;

  it("counts cuts in a minute and the lengths of shots", () => {
    const measures = measure({ durationMs: 30_000, cutsMs: [5_000, 8_000, 20_000] });
    expect(measures).toMatchObject({ shots: 4, cutsPerMinute: 6, shotLength: { shortest: 3, median: 7.5, longest: 12 } });
    expect(ReferenceMeasuresSchema.parse(measures)).toEqual(measures);
    expect(measure()).toMatchObject({ shots: 1, cutsPerMinute: 0 });
    expect(shotsBetween([0, 500, 9_000], 1_000)).toEqual([{ startMs: 0, endMs: 500 }, { startMs: 500, endMs: 1_000 }]);
  });

  it("says how often one person is seen without print beside the captions", () => {
    expect(measure().speakerAlone).toBe(1);
    expect(measure({ people: people(2) }).speakerAlone).toBe(0);
    expect(measure({ people: people(0) }).speakerAlone).toBe(0);
    const title = lineOf(["Total"], 20);
    const half = captioned(3).map((sample, index, all) => (index < all.length / 2 ? sample : { ...sample, lines: [...sample.lines, title] }));
    expect(measure({ samples: half }).speakerAlone).toBeCloseTo(0.5, 1);
  });

  it("goes on without speech", () => {
    expect(measure({ words: [], samples: [] })).toMatchObject({ captions: null, wordsPerMinute: null, speakerAlone: 0 });
  });
});

describe("the frames for the model", () => {
  it("take one of each shot, captions if there are any, and never more than 40", () => {
    const cuts = [2_000, 4_000, 6_000];
    const frames = pickReferenceFrames(cuts, 60_000, [4_500, 5_000, 30_000]);
    expect(frames.length).toBeLessThanOrEqual(40);
    expect(new Set(frames.map(({ shot }) => shot))).toEqual(new Set([1, 2, 3, 4]));
    expect(frames).toContainEqual({ ms: 5_000, shot: 3, hasCaption: true });
    expect(frames.map(({ ms }) => ms)).toEqual(frames.map(({ ms }) => ms).toSorted((a, b) => a - b));
    const many = pickReferenceFrames(Array.from({ length: 99 }, (_, index) => (index + 1) * 1_000), 100_000, []);
    expect(many).toHaveLength(40);
    expect(many.every(({ ms }) => ms < 100_000)).toBe(true);
    expect(pickReferenceFrames([], 1_500, []).length).toBeGreaterThan(0);
  });
});

describe("the numbers in the style", () => {
  const measures = measureReference({ durationMs, picture: { width: 1_080, height: 1_920 }, cutsMs: [], people: [], samples: captioned(3), words: heard }).measures;

  it("set the captions of their own format only", () => {
    const style = withMeasures(ORIGINAL_STYLE, measures);
    expect(style.captions.vertical).toMatchObject({ positionY: 71, wordsPerLine: 3 });
    expect(style.captions.horizontal).toEqual(ORIGINAL_STYLE.captions.horizontal);
    expect(withMeasures(ORIGINAL_STYLE, { ...measures, captions: null })).toEqual(ORIGINAL_STYLE);
  });

  it("are a part of the guide, which has a limit", () => {
    const { guide, problems } = styleGuide("# X\n\n## Never\n- Blur.", [], measures);
    expect(problems).toEqual([]);
    expect(guide).toContain("## Measured in the reference\n- Shots last");
    expect(guide).toMatch(/Captions have \d(\.\d)? words in a line/);
    expect(styleGuide("# X", [], null).problems).toEqual(['STYLE.md needs a part "## Never"']);
    expect(styleGuide(`# X\n## Never\n${"a".repeat(6_000)}`, [], null).problems[0]).toContain("6000 at most");
  });
});
