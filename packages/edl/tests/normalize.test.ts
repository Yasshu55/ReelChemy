import { describe, expect, it } from "vitest";
import {
  normalizeWords,
  TranscriptWordSchema,
  type TranscriptInputWord,
} from "../src/index.ts";

type Time = number | null;
const input = (...times: [Time, Time][]): TranscriptInputWord[] =>
  times.map(([startMs, endMs], index) => ({
    text: `word${index}`,
    startMs,
    endMs,
    confidence: 0.5,
    isFiller: false,
  }));

function repaired(words: TranscriptInputWord[], durationMs = 1_000) {
  const result = normalizeWords(words, durationMs);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.words;
}
const spans = (words: TranscriptInputWord[], durationMs?: number) =>
  repaired(words, durationMs).map((word) => [word.startMs, word.endMs]);
const timing = (words: TranscriptInputWord[]) =>
  repaired(words).map((word) => word.timing);
const failure = (words: TranscriptInputWord[], durationMs = 1_000) => {
  const result = normalizeWords(words, durationMs);
  return result.ok ? null : [result.error.code, result.error.wordIndex];
};

describe("normalizeWords", () => {
  it("accepts an empty transcript", () => {
    expect(repaired([])).toEqual([]);
  });

  it("keeps measured times, text, order and confidence", () => {
    const words = input([100, 300], [300, 450]);
    words[1] = { ...words[1]!, confidence: null, isFiller: true };
    expect(repaired(words)).toEqual([
      {
        id: "w_0001",
        text: "word0",
        startMs: 100,
        endMs: 300,
        confidence: 0.5,
        isFiller: false,
        timing: "measured",
      },
      {
        id: "w_0002",
        text: "word1",
        startMs: 300,
        endMs: 450,
        confidence: null,
        isFiller: true,
        timing: "measured",
      },
    ]);
  });

  it("gives the same ids when only the text changes", () => {
    const words = input([0, 100], [100, 200]);
    const renamed = words.map((word) => ({ ...word, text: "other" }));
    expect(repaired(renamed).map((word) => word.id)).toEqual(
      repaired(words).map((word) => word.id),
    );
  });

  describe("overlapping measured words", () => {
    it("splits the overlap at its integer midpoint", () => {
      expect(spans(input([100, 300], [200, 400]))).toEqual([
        [100, 250],
        [250, 400],
      ]);
      expect(spans(input([100, 301], [200, 400]))).toEqual([
        [100, 250],
        [250, 400],
      ]);
      expect(timing(input([100, 300], [200, 400]))).toEqual([
        "measured",
        "measured",
      ]);
    });

    it("splits equal starts, contained words and chains", () => {
      expect(spans(input([100, 300], [100, 400]))).toEqual([
        [100, 200],
        [200, 400],
      ]);
      expect(spans(input([0, 900], [100, 200]))).toEqual([
        [0, 150],
        [150, 200],
      ]);
      expect(spans(input([0, 300], [200, 500], [400, 700]))).toEqual([
        [0, 250],
        [250, 450],
        [450, 700],
      ]);
    });

    it("fails when a word would lose its whole length", () => {
      expect(failure(input([100, 101], [100, 101]))).toEqual([
        "contradictory_anchors",
        1,
      ]);
    });
  });

  describe("missing times", () => {
    it("shares an odd gap by cumulative floor boundaries", () => {
      // The example in SPEC.md §7.2.
      const words = input([0, 100], [null, null], [null, null], [501, 600]);
      expect(spans(words)).toEqual([
        [0, 100],
        [100, 300],
        [300, 501],
        [501, 600],
      ]);
      expect(timing(words)).toEqual([
        "measured",
        "interpolated",
        "interpolated",
        "measured",
      ]);
    });

    it("keeps the known side of a one-sided null", () => {
      expect(spans(input([0, 100], [150, null], [400, 500]))).toEqual([
        [0, 100],
        [150, 400],
        [400, 500],
      ]);
      expect(spans(input([0, 100], [null, 350], [400, 500]))).toEqual([
        [0, 100],
        [100, 350],
        [400, 500],
      ]);
      expect(timing(input([0, 100], [150, null], [400, 500]))[1]).toBe(
        "interpolated",
      );
    });

    it("treats a run between two one-sided nulls as one run", () => {
      expect(spans(input([100, null], [null, null], [null, 700]))).toEqual([
        [100, 300],
        [300, 500],
        [500, 700],
      ]);
      expect(spans(input([null, 300], [400, null], [600, 700]))).toEqual([
        [0, 300],
        [400, 600],
        [600, 700],
      ]);
    });

    it("uses 0 and the source duration for leading and trailing runs", () => {
      expect(
        spans(input([null, null], [null, null], [101, 200], [null, null])),
      ).toEqual([
        [0, 50],
        [50, 101],
        [101, 200],
        [200, 1_000],
      ]);
    });

    it("keeps unknown confidence unknown", () => {
      const words = input([0, 100], [null, null]);
      words[1] = { ...words[1]!, confidence: null };
      expect(repaired(words)[1]?.confidence).toBeNull();
    });
  });

  describe("typed failures", () => {
    it("fails when every time is missing", () => {
      expect(failure(input([null, null], [null, null]))).toEqual([
        "no_timing",
        null,
      ]);
    });

    it("fails with less than 1 ms per word and accepts exactly 1 ms", () => {
      const run = (end: number) =>
        input([0, 100], [null, null], [null, null], [end, 500]);
      expect(failure(run(101))).toEqual(["insufficient_time", 1]);
      expect(failure(run(100))).toEqual(["insufficient_time", 1]);
      expect(spans(run(102)).slice(1, 3)).toEqual([
        [100, 101],
        [101, 102],
      ]);
      expect(failure(input([900, 1_000], [null, null]))).toEqual([
        "insufficient_time",
        1,
      ]);
    });

    it.each([
      ["reversed word", input([300, 200]), 0],
      ["zero-length word", input([300, 300]), 0],
      ["unordered words", input([300, 400], [100, 200]), 1],
      ["unordered overlap", input([300, 400], [200, 350]), 1],
      ["end past the source", input([900, 1_001]), 0],
      ["start past the source", input([0, 10], [1_001, null]), 1],
      ["known start inside the previous word", input([0, 500], [400, null]), 1],
      ["anchors crossing a gap", input([500, null], [null, null], [null, 400]), 2],
    ])("fails on a %s", (_name, words, index) => {
      expect(failure(words)).toEqual(["contradictory_anchors", index]);
    });

    it("rejects input that breaks the adapter contract", () => {
      expect(failure(input([0, 100], [0.5, 200]))).toEqual(["invalid_input", 1]);
      expect(failure(input([0, 100]), 0)).toEqual(["invalid_input", null]);
    });
  });

  it("does not change its input", () => {
    const create = () => input([0, 300], [200, 400], [null, null]);
    const words = create();
    repaired(words);
    expect(words).toEqual(create());
  });

  it("restores any pattern of missing times to valid, ordered words", () => {
    // Deterministic generator, so a failure can be reproduced.
    let seed = 7;
    const random = (limit: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % limit;
    };
    for (let round = 0; round < 500; round++) {
      let clock = random(50);
      const known: [number, number][] = Array.from({ length: 12 }, () => {
        const start = clock + random(40);
        const end = start + 20 + random(200);
        clock = end;
        return [start, end];
      });
      const words = input(
        ...known.map(([start, end], index): [Time, Time] => [
          index > 0 && random(3) === 0 ? null : start,
          random(3) === 0 ? null : end,
        ]),
      );
      const result = repaired(words, clock);
      let previousEnd = 0;
      result.forEach((word, index) => {
        expect(TranscriptWordSchema.safeParse(word).success).toBe(true);
        expect(word.startMs).toBeGreaterThanOrEqual(previousEnd);
        previousEnd = word.endMs;
        const source = words[index]!;
        if (source.startMs !== null) expect(word.startMs).toBe(source.startMs);
        if (source.endMs !== null) expect(word.endMs).toBe(source.endMs);
      });
      expect(previousEnd).toBeLessThanOrEqual(clock);
    }
  });
});
