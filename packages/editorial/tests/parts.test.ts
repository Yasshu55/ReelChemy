// Long videos, which are planned in parts of about a minute.
import { type Analysis, compileInitialEdl, type EdlV1, endsSentence, normalizeWords, sceneStatus } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import { applyGroups, askForPlan, describeVideo, divideVideo, firstChoice, joinParts, MAX_VIDEO_FOOTAGE, partWith, type PlanContext, PlanSchema, readPlan, sceneOf } from "../src/index.ts";

const SENTENCE = "Every morning I write one page, and it takes ten minutes.".split(" ");

/** Sentences of 11 words at 400 ms each, with a pause after every one. */
function videoOf(sentences: number): PlanContext {
  let at = 0;
  const silences: Analysis["silences"] = [];
  const heard = Array.from({ length: sentences }, () => {
    const words = SENTENCE.map((text) => ({ text, startMs: at, endMs: (at += 400), confidence: 0.9, isFiller: false }));
    silences.push({ startMs: at, endMs: at + 600 });
    at += 600;
    return words;
  }).flat();
  const words = normalizeWords(heard, at);
  if (!words.ok) throw new Error(words.error.message);
  const analysis: Analysis = { sourceDurationMs: at, silences };
  let clip = 0;
  return {
    edl: compileInitialEdl(words.words, analysis), analysis, images: [], proposalId: "p",
    newClipId: () => `3b9d5e0c-8a55-4c4c-8c1e-${String((clip += 1)).padStart(12, "0")}`,
  };
}
const long = videoOf(58);
const parts = divideVideo(long);
const ids = (edl: EdlV1, from: number, to: number) => edl.words.slice(from, to).map(({ id }) => id);

/** A cut, a scene and another that returns to it, all in the words of the part. */
const answerFor = ({ edl }: PlanContext) => {
  const scene = (from: number, more: object) => ({
    kind: "scene", reason: "It helps.", uncertain: false, needs: [],
    operations: [{
      op: "add_scene",
      scene: {
        firstWordId: edl.words[from]!.id, lastWordId: edl.words[from + 10]!.id, purpose: "x", layout: "speaker", heading: null,
        framing: { move: "hold", wordId: null }, elements: [{ kind: "takeaway", version: 1, wordIds: ids(edl, from + 3, from + 6) }], reveals: [], returnsTo: null, ...more,
      },
    }],
  });
  return JSON.stringify({
    summary: "One part.",
    groups: [
      scene(0, {}),
      scene(22, { layout: "split", elements: [{ kind: "phrase", version: 1, wordIds: ids(edl, 24, 28), bigWordIds: ids(edl, 27, 28) }], returnsTo: "group:0" }),
      { kind: "cut", reason: "Said twice.", uncertain: false, needs: [], operations: [{ op: "toggle_words_deleted", wordIds: ids(edl, 11, 22), deleted: true }] },
    ],
  });
};

describe("dividing", () => {
  it("leaves a short video whole", () => {
    const short = videoOf(12);
    expect(divideVideo(short)).toEqual([short]);
    expect(divideVideo(videoOf(0 + 1))).toHaveLength(1);
  });

  it("makes parts of about a minute that begin with a sentence and hold every word once", () => {
    expect(long.analysis.sourceDurationMs).toBeGreaterThan(280_000);
    expect(parts).toHaveLength(5);
    expect(parts.flatMap(({ edl }) => edl.words)).toEqual(long.edl.words);
    for (const { edl, analysis } of parts) {
      expect(endsSentence(edl.words.at(-1)!.text)).toBe(true);
      const seconds = (edl.words.at(-1)!.endMs - edl.words[0]!.startMs) / 1_000;
      expect(seconds).toBeGreaterThan(45);
      expect(seconds).toBeLessThan(75);
      expect(analysis.silences.length).toBeLessThan(15);
    }
    expect(partWith(parts, parts[3]!.edl.words[5]!.id)).toBe(parts[3]);
  });

  it("never divides a scene that the video has", () => {
    const [first, last] = [parts[1]!.edl.words[0]!, parts[1]!.edl.words[12]!];
    const before = parts[0]!.edl.words.at(-5)!;
    const [plan] = [readPlan(JSON.stringify({ summary: "x", groups: [{ kind: "scene", reason: "x", uncertain: false, needs: [], operations: [{ op: "add_scene", scene: { firstWordId: before.id, lastWordId: last.id, purpose: "x", layout: "speaker", heading: null, framing: { move: "push_in", wordId: null }, elements: [], reveals: [], returnsTo: null } }] }] }), long)];
    const made = applyGroups(long, { summary: "x", groups: plan!.groups }, new Set(["g1"])).result;
    if (!made.ok) throw new Error(made.error.message);
    const again = divideVideo({ ...long, edl: made.edl });
    const holding = again.filter(({ edl }) => (edl.scenes ?? []).length > 0);
    expect(holding).toHaveLength(1);
    expect(holding[0]!.edl.words.map(({ id }) => id)).toEqual(expect.arrayContaining([before.id, first.id, last.id]));
  });

  it("tells the model where the part is, and limits the clips of the whole video", () => {
    const { place, edl, analysis } = parts[2]!;
    expect(place!.clips * parts.length).toBeLessThanOrEqual(MAX_VIDEO_FOOTAGE);
    const question = askForPlan(describeVideo(edl, analysis, []), "Calm", true, place);
    expect(question).toContain("part 3 of 5");
    expect(question).toMatch(/Calm$/);
    expect(question).not.toContain(long.edl.words[0]!.id);
  });
});

describe("joining", () => {
  const readings = parts.map((part) => readPlan(answerFor(part), part));
  const plan = joinParts(long, readings);

  it("keeps every idea, with cuts first, its own number and its ties", () => {
    expect(readings.map(({ problems }) => problems)).toEqual(parts.map(() => []));
    expect(plan.dropped).toBe(0);
    expect(plan.groups).toHaveLength(15);
    expect(new Set(plan.groups.map(({ id }) => id)).size).toBe(15);
    expect(plan.groups.slice(0, 5).every(({ kind }) => kind === "cut")).toBe(true);
    const { problems: _, refused: __, dull: ___, ...stored } = plan;
    expect(() => PlanSchema.parse({ ...stored, footage: undefined })).not.toThrow();
  });

  it("works on the whole video", () => {
    const { result } = applyGroups(long, { summary: "x", groups: plan.groups }, firstChoice(plan.groups));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.edl.scenes).toHaveLength(10);
    expect([...sceneStatus(result.edl).values()].every(({ active }) => active)).toBe(true);
    // Each returns to the scene of its own part.
    const scenes = result.edl.scenes!;
    scenes.forEach(({ returnsTo }, index) => expect(returnsTo).toBe(index % 2 === 1 ? scenes[index - 1]!.id : null));
  });

  it("leaves out what does not work in the whole video", () => {
    const twice = joinParts(long, [readings[0]!, readings[0]!]);
    expect(twice.groups.filter((group) => sceneOf(group))).toHaveLength(2);
    expect(twice.dropped).toBe(2);
  });
});
