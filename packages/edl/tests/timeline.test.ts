import { describe, expect, it } from "vitest";
import {
  countCutWords,
  type EdlV1,
  buildSchedule,
  mapOutputFrameToSourceFrame,
  mapOutputFrameToSourceMs,
  mapSourceMsToOutputFrame,
  placeWord,
  quantizeMs,
  type Schedule,
} from "../src/index.ts";

const schedule = (...keeps: [number, number][]) =>
  buildSchedule(
    keeps.map(([startMs, endMs]) => ({
      id: `seg_${startMs}_${endMs}`,
      startMs,
      endMs,
    })),
  );

/** The source frame shown at each output frame, read back through the map. */
const shownFrames = (s: Schedule) =>
  Array.from({ length: s.durationInFrames }, (_, frame) =>
    mapOutputFrameToSourceFrame(s, frame),
  );

/**
 * Independent oracle: frame n is kept when its start, n * 1000 / 30 ms, lies
 * in a keep. Compares 1000n with 30t so it stays in exact integers.
 */
const expectedFrames = (keeps: [number, number][], durationMs: number) => {
  const frames: number[] = [];
  for (let n = 0; n * 1_000 < durationMs * 30; n++) {
    if (keeps.some(([a, b]) => n * 1_000 >= a * 30 && n * 1_000 < b * 30)) {
      frames.push(n);
    }
  }
  return frames;
};

describe("quantizeMs", () => {
  it("rounds up to the next frame start and keeps exact starts", () => {
    expect([0, 1, 33, 34, 66, 67, 100, 101, 60_000].map(quantizeMs)).toEqual([
      0, 1, 1, 2, 2, 3, 3, 4, 1_800,
    ]);
  });
});

describe("buildSchedule", () => {
  it("plays an uncut source once", () => {
    const s = schedule([0, 1_000]);
    expect(s.durationInFrames).toBe(30);
    expect(s.ranges).toHaveLength(1);
    expect(shownFrames(s)).toEqual(Array.from({ length: 30 }, (_, i) => i));
  });

  it("removes a cut and offsets what follows", () => {
    const s = schedule([0, 500], [1_000, 1_200]);
    expect(
      s.ranges.map((r) => [
        r.sourceStartFrame,
        r.sourceEndFrame,
        r.outputStartFrame,
      ]),
    ).toEqual([
      [0, 15, 0],
      [30, 36, 15],
    ]);
    expect(shownFrames(s).slice(13, 18)).toEqual([13, 14, 30, 31, 32]);
  });

  it("joins ranges when a cut holds no frame start, and keeps both bounds", () => {
    // Frame 31 starts at 1033.33 ms, so [1010, 1020) removes no frame.
    const s = schedule([0, 1_010], [1_020, 2_000]);
    expect(s.ranges).toHaveLength(1);
    expect(s.durationInFrames).toBe(60);
    expect(s.ranges[0]?.keeps.map((k) => [k.startMs, k.endMs])).toEqual([
      [0, 1_010],
      [1_020, 2_000],
    ]);
  });

  it("removes one frame when a short cut holds one frame start", () => {
    const s = schedule([0, 1_030], [1_040, 2_000]);
    expect(s.ranges).toHaveLength(2);
    expect(shownFrames(s)).not.toContain(31);
    expect(s.durationInFrames).toBe(59);
  });

  it("drops keeps that hold no frame start", () => {
    const s = schedule([0, 100], [110, 120], [200, 300]);
    expect(s.ranges.flatMap((r) => r.keeps.map((k) => k.id))).toEqual([
      "seg_0_100",
      "seg_200_300",
    ]);
    expect(schedule([1, 2]).durationInFrames).toBe(0);
    expect(schedule().durationInFrames).toBe(0);
  });
});

describe("mapSourceMsToOutputFrame", () => {
  const s = schedule([0, 500], [1_000, 1_200]);
  const at = (ms: number) => mapSourceMsToOutputFrame(s, ms);

  it("includes the start and excludes the end of each keep", () => {
    expect([at(0), at(499), at(500)]).toEqual([0, 14, null]);
    expect([at(999), at(1_000), at(1_199)]).toEqual([null, 15, 20]);
  });

  it("maps removed time, EOF and invalid times to null", () => {
    expect([at(750), at(1_200), at(5_000), at(-1)]).toEqual([
      null,
      null,
      null,
      null,
    ]);
  });

  it("finds the frame that contains the instant", () => {
    expect([at(33), at(34), at(66), at(67)]).toEqual([0, 1, 1, 2]);
  });

  it("clamps an onset to the first frame of its own keep", () => {
    // 515 ms is in frame 15, but this keep first shows frame 16.
    const cut = schedule([0, 300], [510, 1_000]);
    expect(cut.ranges[1]?.sourceStartFrame).toBe(16);
    expect(mapSourceMsToOutputFrame(cut, 515)).toBe(9);
    // The same holds inside a joined range.
    const joined = schedule([0, 1_010], [1_020, 2_000]);
    expect(mapSourceMsToOutputFrame(joined, 1_025)).toBe(31);
    expect(mapSourceMsToOutputFrame(joined, 1_015)).toBeNull();
  });

  it("maps a keep without a frame to null", () => {
    const short = schedule([0, 100], [110, 120], [200, 300]);
    expect(mapSourceMsToOutputFrame(short, 115)).toBeNull();
  });
});

describe("reverse lookup", () => {
  it("returns null outside the output", () => {
    const s = schedule([0, 500]);
    for (const frame of [-1, 15, 0.5, Number.NaN]) {
      expect(mapOutputFrameToSourceFrame(s, frame)).toBeNull();
      expect(mapOutputFrameToSourceMs(s, frame)).toBeNull();
    }
  });

  it("returns the first whole millisecond of the frame", () => {
    const s = schedule([0, 500], [1_000, 1_200]);
    expect(
      [0, 1, 14, 15, 16].map((f) => mapOutputFrameToSourceMs(s, f)),
    ).toEqual([0, 34, 467, 1_000, 1_034]);
  });

  it("stays inside a keep that ends right after the frame start", () => {
    // Frame 1 starts at 33.33 ms and the keep ends at 34 ms.
    expect(mapOutputFrameToSourceMs(schedule([0, 34]), 1)).toBe(33);
  });
});

describe("100 joins", () => {
  // 101 keeps with uneven lengths and gaps, none aligned to frames.
  const keeps: [number, number][] = [];
  let clock = 7;
  for (let i = 0; i < 101; i++) {
    const end = clock + 211 + ((i * 37) % 143);
    keeps.push([clock, end]);
    clock = end + 101 + ((i * 53) % 97);
  }
  const s = schedule(...keeps);
  const frames = expectedFrames(keeps, clock);

  it("matches explicit source frame IDs with no drift", () => {
    expect(clock).toBeLessThan(60_000);
    expect(s.ranges).toHaveLength(101);
    expect(shownFrames(s)).toEqual(frames);
    expect(s.durationInFrames).toBe(frames.length);
  });

  it("round-trips every output frame", () => {
    for (let frame = 0; frame < s.durationInFrames; frame++) {
      const ms = mapOutputFrameToSourceMs(s, frame);
      const endsAtOnce = keeps.some(([, end]) => ms === end - 1);
      const back = mapSourceMsToOutputFrame(s, ms ?? -1);
      if (endsAtOnce) expect(frame - (back ?? -9)).toBeLessThanOrEqual(1);
      else expect(back).toBe(frame);
    }
  });

  it("maps every kept millisecond to a frame of its own keep", () => {
    for (const [start, end] of keeps) {
      const firstFrame = frames.find((n) => n * 1_000 >= start * 30);
      for (let ms = start; ms < end; ms++) {
        // The last frame that has started by `ms`, or the keep's first frame.
        const started = frames.filter(
          (n) => n * 1_000 >= start * 30 && n * 1_000 <= ms * 30,
        );
        const shown = started.at(-1) ?? firstFrame ?? -1;
        const mapped = mapSourceMsToOutputFrame(s, ms);
        if (mapped !== frames.indexOf(shown)) {
          expect.fail(`${ms} ms mapped to ${mapped}, expected frame ${shown}`);
        }
      }
      expect(mapSourceMsToOutputFrame(s, end)).toBeNull();
    }
  });
});

it("counts the words that a cut goes through", () => {
  const word = (startMs: number, endMs: number, deleted = false) => ({ id: `w_${startMs}`, text: "x", startMs, endMs, deleted }) as unknown as EdlV1["words"][number];
  const words = [word(0, 500), word(600, 1_000), word(1_100, 1_600), word(1_700, 2_000, true)];
  const cut = (...edges: [number, number][]) => countCutWords({ words, keepSegments: edges.map(([startMs, endMs], i) => ({ id: `s_${i}`, startMs, endMs })) });
  expect(cut([0, 1_050], [1_080, 1_650])).toBe(0);
  // Nobody hears 30 ms less.
  expect(cut([0, 970], [1_130, 1_650])).toBe(0);
  expect(cut([0, 800], [1_300, 1_650])).toBe(2);
  expect(cut([0, 1_850])).toBe(0);
});

describe("placeWord", () => {
  const word = (startMs: number, endMs: number, deleted = false) => ({
    startMs,
    endMs,
    deleted,
  });

  it("starts at the frame containing the onset, after earlier cuts", () => {
    const s = schedule([0, 500], [1_000, 2_000]);
    expect(placeWord(s, word(210, 400))).toEqual({ rangeIndex: 0, startFrame: 6, endFrame: 12 });
    expect(placeWord(s, word(1_110, 1_400))).toEqual({ rangeIndex: 1, startFrame: 18, endFrame: 27 });
  });

  it("starts where a partly removed word begins to be heard", () => {
    const s = schedule([0, 500], [1_000, 2_000]);
    expect(placeWord(s, word(900, 1_100))).toEqual({ rangeIndex: 1, startFrame: 15, endFrame: 18 });
    expect(placeWord(s, word(400, 1_100))).toEqual({ rangeIndex: 0, startFrame: 12, endFrame: 15 });
  });

  it("hides deleted and fully removed words", () => {
    const s = schedule([0, 500], [701, 730], [1_000, 2_000]);
    expect(placeWord(s, word(100, 200, true))).toBeNull();
    expect(placeWord(s, word(600, 700))).toBeNull();
    expect(placeWord(s, word(500, 1_000))).toBeNull(); // the short keep holds no frame
    expect(placeWord(s, word(2_000, 2_100))).toBeNull();
  });

  it("gives a word shorter than a frame one frame", () => {
    const s = schedule([0, 1_000]);
    expect(placeWord(s, word(110, 120))).toEqual({ rangeIndex: 0, startFrame: 3, endFrame: 4 });
  });
});
