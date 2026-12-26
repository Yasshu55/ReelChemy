import { compileInitialEdl, type EdlV1, normalizeWords, placeWords } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import { planMusic } from "../src/index.ts";

// How loud the music of the user is in each frame (SPEC.md §7.9).

const music = { assetId: "11111111-1111-4111-8111-111111111111", volume: 0.6, duck: 0.75 };
/** Words from second 2 to 4, with a short breath, and from 7 to 8, in 12 seconds. */
const spoken = [[2_000, 2_900], [3_200, 4_000], [7_000, 8_000]].map(([startMs, endMs], i) => ({ text: `word${i}`, startMs: startMs!, endMs: endMs!, confidence: 0.9, isFiller: false }));
const words = normalizeWords(spoken, 12_000);
if (!words.ok) throw new Error(words.error.code);
const edl: EdlV1 = { ...compileInitialEdl(words.words, { sourceDurationMs: 12_000, silences: [] }), keepSegments: [{ id: "all", startMs: 0, endMs: 12_000 }], music };
const levels = planMusic(edl);
const LOW = 0.6 * 0.25;

describe("the music", () => {
  it("is down for every frame in which a word is spoken, and up in between", () => {
    expect(levels).toHaveLength(360);
    expect(placeWords(edl).map(({ startFrame, endFrame }) => [startFrame, endFrame])).toEqual([[60, 87], [96, 120], [210, 240]]);
    for (const { startFrame, endFrame } of placeWords(edl)) {
      for (let frame = startFrame; frame < endFrame; frame += 1) expect(levels[frame], String(frame)).toBeCloseTo(LOW, 9);
    }
    // A breath is too short to come back. A pause is not.
    for (let frame = 87; frame < 96; frame += 1) expect(levels[frame]).toBeCloseTo(LOW, 9);
    expect(levels[30]).toBe(0.6);
    expect(levels[170]).toBe(0.6);
  });

  it("goes down before a word and comes back slower, without a jump", () => {
    expect(levels[51]).toBeCloseTo(0.6, 9);
    expect(levels[56]).toBeLessThan(0.6);
    expect(levels[125]).toBeGreaterThan(LOW);
    expect(levels[125]).toBeLessThan(0.6);
    expect(levels[135]).toBeCloseTo(0.6, 9);
    const steps = levels.slice(1).map((level, i) => Math.abs(level - levels[i]!));
    expect(Math.max(...steps)).toBeLessThan(0.1);
  });

  it("fades out, and the last frame is silent", () => {
    expect(levels[290]).toBeCloseTo(0.6, 2);
    expect(levels[330]).toBeLessThan(0.4);
    expect(levels.at(-1)).toBe(0);
    const end = levels.slice(300);
    expect(end.every((level, i) => i === 0 || level <= end[i - 1]!)).toBe(true);
    // A short video keeps most of its music.
    const short = planMusic({ ...edl, keepSegments: [{ id: "a", startMs: 0, endMs: 2_000 }] });
    expect(short[40]).toBeGreaterThan(0.5);
    expect(short.at(-1)).toBe(0);
  });

  it("follows the cut, and not the recording", () => {
    const cut = planMusic({ ...edl, keepSegments: [{ id: "a", startMs: 6_000, endMs: 12_000 }] });
    expect(cut).toHaveLength(180);
    expect(cut[10]).toBeCloseTo(0.6, 9);
    expect(cut[45]).toBeCloseTo(LOW, 9);
    // A removed word lowers nothing.
    const quiet = planMusic({ ...edl, words: edl.words.map((word) => ({ ...word, deleted: true })) });
    expect(quiet[75]).toBe(0.6);
  });

  it("can stay as it is while somebody speaks, or go away completely", () => {
    expect(planMusic({ ...edl, music: { ...music, duck: 0 } })[75]).toBe(0.6);
    expect(planMusic({ ...edl, music: { ...music, duck: 1 } })[75]).toBeCloseTo(0, 9);
    const { music: _, ...without } = edl;
    expect(new Set(planMusic(without))).toEqual(new Set([0]));
  });
});
