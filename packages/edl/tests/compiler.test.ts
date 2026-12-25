import { describe, expect, it } from "vitest";
import {
  buildSchedule,
  compileInitialEdl,
  deriveKeepSegments,
  EdlV1Schema,
  formatOf,
  type TranscriptWord,
} from "../src/index.ts";

let nextId = 0;
const word = (
  startMs: number,
  endMs: number,
  changes: Partial<TranscriptWord> = {},
): TranscriptWord => ({
  id: `w_${++nextId}`,
  text: "word",
  startMs,
  endMs,
  confidence: 0.9,
  isFiller: false,
  timing: "measured",
  ...changes,
});
const filler = (startMs: number, endMs: number, text = "um") =>
  word(startMs, endMs, { text, isFiller: true });

const silences = (...pairs: [number, number][]) =>
  pairs.map(([startMs, endMs]) => ({ startMs, endMs }));
const compile = (
  words: TranscriptWord[],
  silent: [number, number][],
  sourceDurationMs = 2_000,
) =>
  compileInitialEdl(words, { sourceDurationMs, silences: silences(...silent) });
const bounds = (keeps: { startMs: number; endMs: number }[]) =>
  keeps.map((keep) => [keep.startMs, keep.endMs]);

const derive = (changes: Partial<Parameters<typeof deriveKeepSegments>[0]>) =>
  bounds(
    deriveKeepSegments({
      words: [],
      silences: [],
      sourceDurationMs: 2_000,
      silenceThresholdMs: 150,
      paddingMs: 60,
      manualCuts: [],
      ...changes,
    }),
  );

describe("the um fixture from SPEC.md §7.3", () => {
  const words = () => [word(0, 500), filler(900, 1_050), word(1_500, 2_000)];
  const silent: [number, number][] = [
    [500, 900],
    [1_050, 1_500],
  ];

  it("merges both silences and the um into the cut [560, 1440)", () => {
    const edl = compile(words(), silent);
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 560],
      [1_440, 2_000],
    ]);
    expect(edl.words.map((w) => w.deleted)).toEqual([false, true, false]);
    expect(edl.keepSegments.map((k) => k.id)).toEqual([
      "seg_0_560",
      "seg_1440_2000",
    ]);
  });

  it("protects a restored um with padding on both sides", () => {
    const restored = words().map((w) => ({ ...w, deleted: false }));
    expect(derive({ words: restored, silences: silences(...silent) })).toEqual([
      [0, 560],
      [840, 1_110],
      [1_440, 2_000],
    ]);
  });
});

describe("fillers", () => {
  it("removes all of an uh that overlaps silence", () => {
    // The detector heard the quiet tail of the uh as silence.
    const edl = compile(
      [word(0, 500), filler(500, 700, "uh"), word(1_200, 2_000)],
      [[620, 1_200]],
    );
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 500],
      [1_140, 2_000],
    ]);
  });

  it("leaves no sliver of silence beside a short um", () => {
    // The um is shorter than the padding on each side.
    const edl = compile(
      [word(0, 890), filler(900, 930), word(1_500, 2_000)],
      [[890, 1_500]],
    );
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 900],
      [1_440, 2_000],
    ]);
  });

  it("cuts a filler inside speech exactly, without padding", () => {
    const edl = compile(
      [word(0, 500), filler(500, 700), word(700, 2_000)],
      [],
    );
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 500],
      [700, 2_000],
    ]);
  });

  it("never deletes a filler with estimated times, and protects it", () => {
    const uncertain = { ...filler(800, 1_200), timing: "interpolated" as const };
    const edl = compile(
      [word(0, 500), uncertain, word(1_500, 2_000)],
      [[500, 1_500]],
    );
    expect(edl.words[1]).toMatchObject({ deleted: false, isFiller: true });
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 560],
      [740, 1_260],
      [1_440, 2_000],
    ]);
  });
});

describe("silences", () => {
  it("cuts from exactly 150 ms by default", () => {
    const speech = () => [word(0, 500), word(700, 2_000)];
    const edl = compile(speech(), [[500, 650]]);
    expect(edl.silenceThresholdMs).toBe(150);
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 560],
      [590, 2_000],
    ]);
    expect(bounds(compile(speech(), [[500, 649]]).keepSegments)).toEqual([
      [0, 2_000],
    ]);
  });

  it("filters by threshold without new analysis", () => {
    const evidence = silences([300, 500], [900, 1_300]);
    const at = (silenceThresholdMs: number) =>
      derive({ silences: evidence, silenceThresholdMs });
    expect(at(200)).toEqual([
      [0, 360],
      [440, 960],
      [1_240, 2_000],
    ]);
    expect(at(201)).toEqual([
      [0, 960],
      [1_240, 2_000],
    ]);
    expect(at(401)).toEqual([[0, 2_000]]);
  });

  it("applies the threshold before removing protected speech", () => {
    // Each remaining part is shorter than 400 ms, but the silence was not.
    expect(
      derive({
        silences: silences([500, 1_100]),
        silenceThresholdMs: 400,
        words: [{ startMs: 750, endMs: 850, deleted: false }],
      }),
    ).toEqual([
      [0, 560],
      [690, 910],
      [1_040, 2_000],
    ]);
  });

  it("removes leading and trailing silence up to the source edges", () => {
    const edl = compile([word(500, 1_500)], [
      [0, 500],
      [1_500, 2_000],
    ]);
    expect(bounds(edl.keepSegments)).toEqual([[440, 1_560]]);
  });

  it("skips a cut that padding consumes", () => {
    expect(
      derive({ silences: silences([500, 700]), paddingMs: 100 }),
    ).toEqual([[0, 2_000]]);
  });

  it("keeps sound that has no transcript", () => {
    const edl = compile([word(0, 400)], [[400, 800]]);
    expect(bounds(edl.keepSegments)).toEqual([
      [0, 460],
      [740, 2_000],
    ]);
  });
});

describe("manual cuts", () => {
  it("are removed last, even over protected words", () => {
    expect(
      derive({
        words: [{ startMs: 0, endMs: 1_000, deleted: false }],
        silences: silences([1_000, 1_500]),
        manualCuts: [{ startMs: 200, endMs: 1_100 }],
      }),
    ).toEqual([
      [0, 200],
      [1_440, 2_000],
    ]);
  });
});

describe("hook", () => {
  const emphasis = (words: TranscriptWord[]) =>
    compile(words, []).words.map((w) => w.emphasis);

  it("marks only the first visible word", () => {
    expect(emphasis([word(0, 400), word(400, 800)])).toEqual(["hook", "none"]);
    expect(
      emphasis([filler(0, 200), word(200, 600), word(600, 900)]),
    ).toEqual(["none", "hook", "none"]);
  });
});

describe("clips with little or no speech", () => {
  it("keeps an empty transcript playable", () => {
    const edl = compile([], []);
    expect(edl.words).toEqual([]);
    expect(bounds(edl.keepSegments)).toEqual([[0, 2_000]]);
  });

  it("keeps the whole source when everything is silent", () => {
    const edl = compile([], [[0, 2_000]]);
    expect(bounds(edl.keepSegments)).toEqual([[0, 2_000]]);
    // A later recompute with the same evidence must agree.
    expect(derive({ silences: silences([0, 2_000]) })).toEqual([[0, 2_000]]);
  });

  it("restores fillers when cutting them would erase everything", () => {
    const edl = compile([filler(500, 700)], [
      [0, 500],
      [700, 2_000],
    ]);
    expect(bounds(edl.keepSegments)).toEqual([[0, 2_000]]);
    expect(edl.words[0]).toMatchObject({ deleted: false, emphasis: "hook" });
  });

  it("treats a remainder shorter than one frame as erased", () => {
    // Only [1, 21) would survive, and no frame starts inside it.
    const edl = compile([filler(21, 2_000)], [], 2_000);
    expect(buildSchedule(edl.keepSegments).durationInFrames).toBe(1);
    const none = compile([filler(0, 1), filler(21, 2_000)], []);
    expect(bounds(none.keepSegments)).toEqual([[0, 2_000]]);
    expect(none.words.every((w) => !w.deleted)).toBe(true);
  });

  it("reports user edits that erase everything as empty", () => {
    expect(
      derive({ words: [{ startMs: 0, endMs: 2_000, deleted: true }] }),
    ).toEqual([]);
    expect(derive({ manualCuts: [{ startMs: 0, endMs: 2_000 }] })).toEqual([]);
  });
});

describe("the format", () => {
  it("is vertical unless told, and sets where captions start", () => {
    const analysis = { sourceDurationMs: 1_000, silences: [] };
    expect(compileInitialEdl([], analysis).meta).toEqual({ fps: 30, width: 1080, height: 1920, sourceDurationMs: 1_000 });
    const picture = { width: 3_413, height: 1_920 };
    const wide = compileInitialEdl([], analysis, "gentle", { format: formatOf(picture), picture });
    expect(wide.meta).toEqual({ fps: 30, width: 1920, height: 1080, sourceDurationMs: 1_000, picture });
    expect(wide.captionStyle).toMatchObject({ positionY: 85, fontSize: 60, wordsPerLine: 5 });
    expect(EdlV1Schema.parse(wide)).toEqual(wide);
    expect(formatOf({ width: 1_000, height: 1_000 })).toBe("vertical");
  });
});

describe("contract", () => {
  it("shortens vendor text to the caption limit without splitting a character", () => {
    const edl = compile([word(0, 400, { text: `${"x".repeat(63)}😀tail` })], []);
    expect(edl.words[0]?.text).toBe("x".repeat(63));
  });

  it("rejects invalid evidence", () => {
    expect(() => compile([], [[0, 2_001]])).toThrow();
    expect(() => compile([word(1_900, 2_001)], [])).toThrow();
    expect(() => compile([], [], 300_001)).toThrow();
  });

  it("gives the same result for the same input", () => {
    const words = [word(0, 500), filler(900, 1_050), word(1_500, 2_000)];
    const once = compile(words, [[500, 900]]);
    expect(compile(words, [[500, 900]])).toEqual(once);
  });
});
