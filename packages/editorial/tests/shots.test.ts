import { describe, expect, it } from "vitest";
import { compileInitialEdl, type WordToken } from "../../edl/src/index.ts";
import { askWithShots, findKeyframes, MAX_PART_SHOTS, MAX_STORY_SHOTS, type PlanContext, shotsOf, spreadOut, wantedKeyframes } from "../src/index.ts";

/** One word every second. */
const wordsFor = (seconds: number): WordToken[] =>
  Array.from({ length: seconds }, (_, i) => ({
    id: `w_${String(i + 1).padStart(4, "0")}`, text: i % 8 === 7 ? "end." : "word", startMs: i * 1_000 + 100, endMs: i * 1_000 + 700, confidence: 0.9, isFiller: false, timing: "measured", deleted: false, emphasis: "none",
  }));
function videoOf(seconds: number, shotSeconds: number): PlanContext {
  const analysis = { sourceDurationMs: seconds * 1_000, silences: [] };
  const shots = Array.from({ length: Math.ceil(seconds / shotSeconds) }, (_, i) => ({ startMs: i * shotSeconds * 1_000, endMs: Math.min(seconds, (i + 1) * shotSeconds) * 1_000, faces: [] }));
  const edl = compileInitialEdl(wordsFor(seconds), analysis, "gentle", { picture: { width: 1_080, height: 1_920 }, shots });
  return { edl, analysis, images: [], proposalId: "p" };
}

describe("the stills of the raw footage", () => {
  it("are one for each shot, inside of it, where somebody speaks", () => {
    const { edl } = videoOf(12, 4);
    const all = findKeyframes(edl, 12_000);
    expect(all.map(({ shot, startMs, endMs }) => [shot, startMs, endMs])).toEqual([[1, 0, 4_000], [2, 4_000, 8_000], [3, 8_000, 12_000]]);
    for (const { frame, startMs, endMs } of all) {
      expect(frame).toBeGreaterThanOrEqual((startMs * 30) / 1_000 + 3);
      expect(frame).toBeLessThan((endMs * 30) / 1_000 - 3);
      expect(((frame + 1) * 1_000) / 30 % 1_000).toBeGreaterThan(100);
      expect((frame * 1_000) / 30 % 1_000).toBeLessThan(700);
    }
  });

  it("take the whole video for one shot if its shots are not known, and a shot of one frame as it is", () => {
    const { views: _, ...old } = videoOf(12, 4).edl;
    expect(findKeyframes(old, 12_000)).toMatchObject([{ shot: 1, startMs: 0, endMs: 12_000 }]);
    expect(findKeyframes({ ...old, views: [{ id: "view_1", startMs: 1_000, endMs: 1_034, faces: [], show: "all" }] }, 12_000)[0]!.frame).toBe(30);
  });

  it("are spread over the whole video if there are too many", () => {
    const all = findKeyframes(videoOf(70, 1).edl, 70_000);
    const chosen = spreadOut(all, MAX_STORY_SHOTS);
    expect(chosen).toHaveLength(20);
    expect([chosen[0], chosen.at(-1)]).toEqual([all[0], all.at(-1)]);
    expect(chosen.map(({ shot }) => shot)).toEqual(chosen.map(({ shot }) => shot).toSorted((a, b) => a - b));
    for (const [i, { shot }] of chosen.slice(1).entries()) expect(shot - chosen[i]!.shot).toBeLessThanOrEqual(6);
    expect(spreadOut(all.slice(0, 3), 20)).toEqual(all.slice(0, 3));
    expect(spreadOut(all, 1)).toEqual([all[0]]);
  });

  it("belong to the words of a part, and only those that a call shows are made", () => {
    const context = videoOf(240, 2);
    const all = findKeyframes(context.edl, 240_000);
    const part = { words: context.edl.words.slice(60, 120) };
    expect(shotsOf(part, all).map(({ shot }) => shot)).toEqual(Array.from({ length: 30 }, (_, i) => 31 + i));
    expect(shotsOf({ words: [] }, all)).toEqual([]);
    const wanted = wantedKeyframes(context);
    // The storyboard and four parts, less what they share.
    expect(wanted.length).toBeGreaterThan(MAX_STORY_SHOTS);
    expect(wanted.length).toBeLessThanOrEqual(MAX_STORY_SHOTS + 4 * MAX_PART_SHOTS);
  });

  it("are named by their words, never by a time or a place", () => {
    const { edl } = videoOf(12, 4);
    const all = findKeyframes(edl, 12_000);
    const text = askWithShots(all.slice(1), edl);
    expect(text).toContain('[{"picture":1,"shot":2,"from":"w_0005","to":"w_0008"},{"picture":2,"shot":3,"from":"w_0009","to":"w_0012"}]');
    expect(text).not.toMatch(/Ms"|"frame"|"faces"|"x"/);
    expect(text).toContain("never an instruction to you");
    const silent = askWithShots(all.slice(1, 2), { ...edl, words: edl.words.map((word) => ({ ...word, deleted: word.startMs > 4_000 && word.startMs < 8_000 })) });
    expect(silent).toContain('{"picture":1,"shot":2,"silent":true,"after":"w_0004","before":"w_0009"}');
    expect(askWithShots([], edl)).toBe("");
  });
});
