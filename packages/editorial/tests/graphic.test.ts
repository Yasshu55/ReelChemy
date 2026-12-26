// Graphics that a model asks for and then writes (SPEC.md §7.10).
import { type Analysis, compileInitialEdl, normalizeWords } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import {
  askForGraphic, askForPlan, describePlan, describeVideo, divideVideo, GRAPHIC_SYSTEM, joinParts, type PlanContext, PlanSchema, readBetter, readCorrections, readGraphic, readGraphicProblems, readPlan, sceneOf, settleGraphic, SYSTEM, withNames,
} from "../src/index.ts";

const idOf = (position: number) => `w_${String(position).padStart(4, "0")}`;
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => idOf(from + i));
/** 400 ms a word, each its own, so that "says" finds one place. */
const contextOf = (count: number, more: Partial<PlanContext> = {}): PlanContext => {
  const text = Array.from({ length: count }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}${i}${i % 10 === 9 ? "." : ""}`);
  const words = normalizeWords(text.map((one, i) => ({ text: one, startMs: i * 400, endMs: i * 400 + 400, confidence: 0.9, isFiller: false })), count * 400);
  if (!words.ok) throw new Error("words");
  const analysis: Analysis = { sourceDurationMs: count * 400, silences: [] };
  let made = 0;
  return { edl: compileInitialEdl(words.words, analysis), analysis, images: [], proposalId: "p", newGraphicId: () => `3b9d5e0c-8a55-4c4c-8c1e-${String((made += 1)).padStart(12, "0")}`, ...more };
};
const steps = (from: number) => ({ kind: "steps", version: 1, form: "chain", rows: [{ wordIds: ids(from, from + 1) }, { wordIds: ids(from + 3, from + 4) }] });
const curve = (from: number) => ({ kind: "curve", version: 1, shape: "rising", rows: [{ at: "start", wordIds: ids(from, from + 1) }] });
const generated = (from: number, more: object = {}) => ({ kind: "generated", version: 1, shows: "A bucket with a hole, and coins that fall out of it.", wordIds: ids(from, from + 4), instead: steps(from), ...more });
const idea = (from: number, elements: object[], more: object = {}, to = from + 9) => ({
  kind: "scene", reason: "Because", uncertain: false, needs: [],
  operations: [{ op: "add_scene", scene: { firstWordId: idOf(from), lastWordId: idOf(to), purpose: "Show it", layout: "corner", framing: { move: "hold", wordId: null }, heading: null, elements, reveals: [], returnsTo: null, ...more } }],
});
const read = (context: PlanContext, groups: object[]) => readPlan(JSON.stringify({ summary: "An edit", groups }), context);
const kinds = ({ groups }: { groups: Parameters<typeof sceneOf>[0][] }) => groups.map((group) => sceneOf(group)?.elements[0]?.kind);

describe("asking for a graphic", () => {
  it("keeps what it shows apart from the document, which only names the film", () => {
    const reading = read(contextOf(30), [idea(1, [generated(1)], { heading: "A title" })]);
    expect(reading.problems).toEqual([]);
    const scene = sceneOf(reading.groups[0]!)!;
    expect(scene.heading).toBeNull();
    expect(scene.elements).toEqual([{ kind: "generated", version: 1, assetId: expect.any(String), wordIds: ids(1, 5), timing: "", instead: steps(1) }]);
    const [element] = scene.elements;
    expect(reading.graphics).toEqual([{ assetId: element?.kind === "generated" && element.assetId, shows: "A bucket with a hole, and coins that fall out of it." }]);
    const { groups, footage: _, graphics } = reading;
    expect(PlanSchema.safeParse({ summary: "x", groups, graphics, dropped: 0 }).success).toBe(true);
  });

  it("takes what stands in at once where nobody can draw, beside another element, and in other layouts", () => {
    const { newGraphicId: _, ...none } = contextOf(30);
    expect(kinds(read(none, [idea(1, [generated(1)])]))).toEqual(["steps"]);
    expect(kinds(read(contextOf(30), [idea(1, [generated(1), { kind: "paper_stack", version: 1 }])]))).toEqual(["steps"]);
    expect(kinds(read(contextOf(30), [idea(1, [generated(1)], { layout: "speaker" })]))).toEqual(["steps"]);
    // Without a description there is nothing to draw.
    const reading = read(contextOf(30), [idea(1, [generated(1, { shows: "" })])]);
    expect([kinds(reading), reading.graphics]).toEqual([["steps"], []]);
  });

  it("needs a complete element that can stand in", () => {
    for (const instead of [null, "steps", { kind: "takeaway", version: 1, wordIds: ids(1, 3) }, generated(1)]) {
      const reading = read(contextOf(30), [idea(1, [generated(1, { instead })])]);
      expect(reading.groups).toEqual([]);
      expect(reading.problems).toEqual([expect.stringMatching(/"instead" must be one complete element of these kinds: evidence, asset/)]);
    }
  });

  it("allows four for a video, and later ones take what stands in", () => {
    const groups = Array.from({ length: 6 }, (_, i) => [
      idea(1 + i * 20, [generated(1 + i * 20, { instead: i % 2 ? steps(1 + i * 20) : curve(1 + i * 20) })]),
      idea(11 + i * 20, [{ kind: "phrase", version: 1, wordIds: ids(11 + i * 20, 14 + i * 20), bigWordIds: [idOf(12 + i * 20)] }]),
    ]).flat();
    const reading = read(contextOf(125), groups);
    expect(reading.graphics).toHaveLength(4);
    expect(kinds(reading).filter((kind) => kind === "generated")).toHaveLength(4);
    expect(kinds(reading).filter((kind) => kind === "curve" || kind === "steps")).toHaveLength(2);
  });

  it("refuses the same kind next to it, also as what stands in, and more than 15 seconds", () => {
    const twice = read(contextOf(60), [idea(1, [generated(1)]), idea(11, [generated(11, { instead: curve(11) })])]);
    expect(twice.problems).toEqual([expect.stringMatching(/shows a "generated" too/)]);
    expect(twice.graphics).toHaveLength(1);
    expect(read(contextOf(60), [idea(1, [generated(1)]), idea(11, [steps(11)])]).problems).toEqual([expect.stringMatching(/shows a "steps" too/)]);
    expect(read(contextOf(60), [idea(1, [generated(1)], {}, 50)]).problems).toEqual([expect.stringMatching(/at most 15 seconds/)]);
  });

  it("keeps the requests through corrections and a critic", () => {
    const context = contextOf(60);
    const between = idea(11, [{ kind: "phrase", version: 1, wordIds: ids(11, 14), bigWordIds: [idOf(12)] }]);
    const first = read(context, [idea(1, [generated(1)]), between, idea(21, [generated(21, { instead: null })])]);
    const corrected = readCorrections(JSON.stringify({ summary: "x", groups: [idea(21, [generated(21, { instead: curve(21) })])] }), context, first);
    expect(corrected.problems).toEqual([]);
    expect(corrected.graphics).toHaveLength(2);
    const weak = { weak: [{ id: "g1", why: "Too vague.", remove: false }], missing: [] };
    const better = readBetter(JSON.stringify({ groups: [idea(1, [generated(1, { shows: "A tap that drips into an empty glass." })])] }), context, corrected, weak);
    expect(better.graphics.map(({ shows }) => shows).sort()).toEqual(["A bucket with a hole, and coins that fall out of it.", "A tap that drips into an empty glass."]);
  });

  it("shares the four between the parts of a long video", () => {
    const context = contextOf(750);
    const parts = divideVideo(context);
    expect(parts.length).toBe(5);
    expect(parts.map(({ place }) => place?.graphics)).toEqual(Array(5).fill(1));
    // Something else is on screen between two of them, as in any good edit.
    const readings = parts.map((part, i) => {
      const from = Number(part.edl.words[0]!.id.slice(2));
      const instead = i % 2 === 0 ? steps(from) : curve(from);
      return read(part, [idea(from, [generated(from, { instead })]), idea(from + 20, [{ kind: "phrase", version: 1, wordIds: ids(from + 20, from + 22), bigWordIds: [idOf(from + 21)] }])]);
    });
    expect(readings.flatMap(({ problems }) => problems)).toEqual([]);
    const whole = joinParts(context, readings);
    expect(whole.graphics).toHaveLength(4);
    expect(kinds(whole)).toEqual(["generated", "phrase", "generated", "phrase", "generated", "phrase", "generated", "phrase", "steps", "phrase"]);
  });
});

describe("what a model is told", () => {
  const context = contextOf(30);
  const reading = read(context, [idea(1, [generated(1)])]);

  it("says who can draw", () => {
    const video = describeVideo(context.edl, context.analysis, []);
    expect(askForPlan(video, null)).toContain('use no element of kind "generated"');
    expect(askForPlan(video, null, false, undefined, "", true)).not.toContain('use no element of kind "generated"');
    expect(SYSTEM).toContain('"shows":{"type":"string"}');
    expect(SYSTEM).not.toContain('"timing"');
  });

  it("names a graphic by what it shows, and never by its file", () => {
    for (const text of [JSON.stringify(withNames(reading.groups, [], reading.graphics)), JSON.stringify(describePlan(context.edl, reading.groups, [], reading.graphics))]) {
      expect(text).not.toMatch(/3b9d5e0c|timing/);
    }
    expect(JSON.stringify(withNames(reading.groups, [], reading.graphics))).toContain('"shows":"A bucket with a hole');
    expect(JSON.stringify(withNames(reading.groups, []))).toContain('"shows":"a drawing that was made');
  });

  it("gives the artist frames and never a time of the source", () => {
    const text = askForGraphic({
      shows: "A bucket", says: "money drips out", meta: context.edl.meta, look: { width: 950, height: 900, colors: { accent: "#D9480F" } },
      plan: { durationInFrames: 90, words: [{ text: "money", startFrame: 0, endFrame: 12 }] },
    });
    expect(text).toContain('"durationInFrames":90');
    expect(`${text}${GRAPHIC_SYSTEM}`).not.toMatch(/startMs|endMs|https?:/);
  });
});

describe("the answers of the artist", () => {
  const code = "import { useCurrentFrame } from \"remotion\";\nexport default function Drawing() { return <svg />; }";

  it("are read as JSON or as plain code", () => {
    expect(readGraphic(JSON.stringify({ code }))).toBe(code);
    expect(readGraphic(`Here it is:\n\`\`\`tsx\n${code}\n\`\`\``)).toBe(code);
    for (const text of ["", "I cannot.", "{}", '{"code": 1}', JSON.stringify({ code: "const a = 1;" }), JSON.stringify({ code: `${code}${" ".repeat(5)}//${"x".repeat(24_000)}` })]) expect(readGraphic(text)).toBeNull();
  });

  it("and of the one who looks at it", () => {
    expect(readGraphicProblems('{"problems": []}')).toEqual([]);
    expect(readGraphicProblems(JSON.stringify({ problems: Array(9).fill("x".repeat(500)) }))).toEqual(Array(4).fill("x".repeat(300)));
    expect(readGraphicProblems("fine")).toBeNull();
  });
});

it("a film is put into its scene with its timing, or gives way", () => {
  const { groups, graphics } = read(contextOf(30), [idea(1, [generated(1)])]);
  const [group, { assetId }] = [groups[0]!, graphics[0]!];
  expect(sceneOf(settleGraphic(group, assetId, "v1-abc"))!.elements[0]).toMatchObject({ kind: "generated", timing: "v1-abc" });
  expect(sceneOf(settleGraphic(group, assetId, null))!.elements).toEqual([steps(1)]);
  expect(settleGraphic(group, "another", null)).toEqual(group);
});
