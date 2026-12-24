import {
  type Analysis,
  compileInitialEdl,
  type EdlV1,
  normalizeWords,
  type TranscriptWord,
} from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import {
  applyGroups,
  changeScene,
  describeVideo,
  EXAMPLE,
  estimateTokens,
  firstChoice,
  groupAt,
  type Plan,
  type PlanContext,
  PlanSchema,
  readPlan,
  RUBRIC,
  SYSTEM,
  sceneOf,
  toPatch,
  withNeeds,
} from "../src/index.ts";

const IMAGE = { id: "7d1c1f0e-6c0f-4c55-9d2b-2f4f2f0c9a11", description: "My invoices", width: 900, height: 1200 };

/** 400 ms a word, and 900 ms of silence after each sentence. */
function videoOf(text: string, change: (word: TranscriptWord) => Partial<TranscriptWord> = () => ({})) {
  let at = 0;
  const silences: Analysis["silences"] = [];
  const heard = text.split(" ").map((word) => {
    const startMs = at;
    at += 400;
    const endMs = at;
    if (/[.!?]$/.test(word)) {
      silences.push({ startMs: at, endMs: at + 900 });
      at += 900;
    }
    return { text: word, startMs, endMs, confidence: 0.9, isFiller: false };
  });
  const words = normalizeWords(heard, at);
  if (!words.ok) throw new Error(words.error.message);
  const analysis: Analysis = { sourceDurationMs: at, silences };
  return { edl: compileInitialEdl(words.words.map((word) => ({ ...word, ...change(word) })), analysis), analysis };
}
const contextOf = (video: { edl: EdlV1; analysis: Analysis }, more: Partial<PlanContext> = {}): PlanContext => ({
  ...video,
  images: [IMAGE],
  proposalId: "p",
  ...more,
});
const context = contextOf(
  videoOf(
    "Invoices ate my evenings. Every single week. It took me forty, it took me forty minutes per batch. " +
      "Now it takes ten minutes. That's thirty minutes saved. I got my evenings back.",
  ),
);
const idOf = (position: number) => `w_${String(position).padStart(4, "0")}`;
const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => idOf(from + i));

const scene = (from: number, to: number, more: object = {}) => ({
  op: "add_scene",
  scene: {
    firstWordId: idOf(from), lastWordId: idOf(to), purpose: "Show it", layout: "split",
    framing: { move: "hold", wordId: null }, heading: null, elements: [{ kind: "paper_stack", version: 1 }], reveals: [], returnsTo: null, ...more,
  },
});
const group = (kind: string, operations: object[], more: object = {}) =>
  ({ kind, reason: "Because", uncertain: false, needs: [], operations, ...more });
const cut = (from: number, to: number) => ({ op: "toggle_words_deleted", wordIds: ids(from, to), deleted: true });
const read = (groups: unknown[], where = context) => readPlan(JSON.stringify({ summary: "An edit", groups }), where);
const comparison = { kind: "comparison", version: 1, factIds: ["fact_w_0015", "fact_w_0022"], result: { operation: "difference", factId: "fact_w_0025" } };

describe("the instructions", () => {
  it("shows an example that works", () => {
    const video = videoOf(
      "Running wrecked my knees. I used to, I used to run twenty miles a week. Now I run eight miles. And I never, never felt better.",
    );
    const text = JSON.stringify(EXAMPLE.answer).replace(/\bw_(\d+)\b|fact_w_(\d+)\b/g, (all, word: string, fact: string) =>
      word ? idOf(Number(word)) : fact ? `fact_${idOf(Number(fact))}` : all,
    );
    const reading = readPlan(text, contextOf(video, { images: [] }));
    expect(reading.problems).toEqual([]);
    expect(reading.groups.map(({ kind, uncertain }) => [kind, uncertain])).toEqual([
      ["cut", false], ["captions", false], ["scene", false], ["scene", false],
    ]);
    // It also shows the video in the words of describeVideo.
    const shown = describeVideo(video.edl, video.analysis, []) as typeof EXAMPLE.video;
    expect(shown.lines.map(({ words }) => words.filter(([id]) => String(id).startsWith("w")).map(([, word]) => word))).toEqual(
      EXAMPLE.video.lines.map(({ words }) => words.filter(([id]) => String(id).startsWith("w")).map(([, word]) => word)),
    );
    expect(shown.facts.map(({ value, unit }) => [value, unit])).toEqual(EXAMPLE.video.facts.map(({ value, unit }) => [value, unit]));
  });

  it("offers only what a proposal may do, and fits the budget with a long video", () => {
    for (const op of ["toggle_words_deleted", "set_gap_protected", "set_word_emphasis", "set_word_lettering", "add_scene", "remove_scene"]) {
      expect(SYSTEM).toContain(`"const":"${op}"`);
    }
    for (const op of ["set_speaker_focus", "update_caption_style", "add_overlay", "update_word_text", "set_segment_deleted"]) {
      expect(SYSTEM).not.toContain(op);
    }
    expect(RUBRIC.length).toBeGreaterThan(5);
    // 60 s of speech, all of it new.
    const long = videoOf(Array.from({ length: 150 }, (_, i) => `sentence${i}`).join(" "));
    const input = SYSTEM + JSON.stringify(describeVideo(long.edl, long.analysis, Array(8).fill({ ...IMAGE, description: "x".repeat(200) })));
    expect(estimateTokens(input)).toBeLessThan(12_000);
    expect(estimateTokens("வணக்கம்")).toBe(7);
  });
});

describe("what a model is told", () => {
  it("lists words, pauses, facts and images, but no times, colors or private IDs", () => {
    const { edl, analysis } = videoOf("Um I paid 40 dollars. So I left.", ({ text }) =>
      text === "Um" ? { isFiller: true } : text === "So" ? { timing: "interpolated" } : {},
    );
    const styled = { ...edl, words: edl.words.map((word) => (word.text === "left." ? { ...word, lettering: "script" as const, userSet: ["lettering" as const] } : word)) };
    const video = describeVideo(styled, analysis, [IMAGE]) as { lines: { seconds: number; words: unknown[][] }[]; facts: object[]; images: object[] };
    expect(video.lines[0]!.words[0]).toEqual(["w_0001", "Um", "removed", "filler"]);
    expect(video.lines[1]!.words[0]).toEqual(["gap_2000_2900", 0.9, "cut"]);
    expect(video.lines[1]!.words[1]!.slice(0, 3)).toEqual(["w_0006", "So", "estimated time"]);
    expect(video.lines[1]!.words.at(-2)).toEqual(expect.arrayContaining(["left.", "script", "user styled"]));
    expect(video.facts).toEqual([{ id: "fact_w_0004", value: 40, unit: "dollar", says: "40 dollars." }]);
    expect(video.images).toEqual([{ id: "image_1", shows: "My invoices", size: "900x1200" }]);
    expect(JSON.stringify(video)).not.toMatch(new RegExp(`startMs|#[0-9A-F]{6}|${IMAGE.id}`));
  });
});

describe("reading an answer", () => {
  it("keeps good ideas in order, cuts first, with the names of images resolved", () => {
    const plan = read([
      group("scene", [scene(5, 7, { elements: [{ kind: "asset", version: 1, assetId: "image_1", treatment: "stack" }] })]),
      group("scene", [scene(12, 27, { layout: "graphic", elements: [comparison], reveals: [
        { element: 0, part: 0, wordId: "w_0015", sound: null }, { element: 0, part: 1, wordId: "w_0022", sound: "pop" }, { element: 0, part: 2, wordId: "w_0025", sound: "ding" },
      ] })]),
      group("cut", [cut(8, 11)]),
      group("scene", [scene(28, 32, { returnsTo: "group:0" })]),
    ]);
    expect(plan.problems).toEqual([]);
    expect(plan.groups.map(({ id, kind, uncertain }) => [id, kind, uncertain])).toEqual([
      ["g3", "cut", false], ["g1", "scene", false], ["g2", "scene", false], ["g4", "scene", false],
    ]);
    expect(sceneOf(plan.groups[1]!)?.elements[0]).toMatchObject({ assetId: IMAGE.id });
    expect(sceneOf(plan.groups[3]!)?.returnsTo).toBe("group:g1");
    expect(PlanSchema.safeParse({ summary: "An edit", groups: plan.groups, dropped: 0 }).success).toBe(true);
  });

  it.each([
    ["a code block", "```json\n", "\n```"],
    ["a sentence", "Here is the plan: ", " Good luck!"],
  ])("reads JSON inside %s", (_name, before, after) => {
    const text = `${before}${JSON.stringify({ summary: "x", groups: [group("cut", [cut(8, 11)])] })}${after}`;
    expect(readPlan(text, context)).toMatchObject({ groups: [{ kind: "cut" }], problems: [] });
  });

  it("settles small slips without a second call", () => {
    const { firstWordId, lastWordId, purpose, layout } = scene(5, 7).scene;
    const plan = read([
      { kind: "scene", reason: "r".repeat(300), operations: [{ op: "add_scene", scene: { id: "mine", firstWordId, lastWordId, purpose, layout, heading: "Saved 50%", elements: [{ kind: "paper_stack" }], returnsTo: "op:9" } }] },
      group("captions", [{ op: "set_word_lettering", wordIds: ["w_0004", "w_0015"], lettering: "script" }]),
    ]);
    expect(plan.problems).toEqual([]);
    expect(plan.groups[1]!.reason).toHaveLength(200);
    expect(sceneOf(plan.groups[1]!)).toMatchObject({ heading: null, returnsTo: null, reveals: [], framing: { move: "hold", wordId: null } });
    // A figure is never handwritten.
    expect(plan.groups[0]!.operations).toEqual([{ op: "set_word_lettering", wordIds: ["w_0004"], lettering: "script" }]);
  });

  it("names each idea that fails and keeps the others", () => {
    const plan = read([
      group("cut", [cut(8, 11)]),
      group("cut", [{ op: "toggle_words_deleted", wordIds: ["w_9999"], deleted: true }]),
      group("scene", [scene(9, 14)]),
      group("scene", [scene(5, 7)]),
      group("scene", [scene(6, 7)]),
      group("scene", [scene(28, 32, { elements: [{ kind: "asset", version: 1, assetId: "image_2", treatment: "card" }] })]),
      group("scene", [scene(20, 27, { elements: [{ ...comparison, factIds: ["fact_w_0015", "fact_w_0025"], result: { operation: "sum", factId: "fact_w_0022" } }] })]),
      group("scene", [scene(28, 32, { html: "<script>" })]),
      group("captions", [scene(28, 32)]),
      group("scene", [scene(28, 32)], { needs: [7] }),
      group("captions", [{ op: "set_word_emphasis", wordIds: ids(1, 30), emphasis: "accent" }]),
      group("scene", [{ op: "set_speaker_focus", focus: { x: 1, y: 1 } }]),
      "nonsense",
    ]);
    expect(plan.groups.map(({ id }) => id)).toEqual(["g1", "g4"]);
    expect(plan.dropped).toBe(11);
    expect(plan.problems).toHaveLength(11);
    const about = (position: number) => plan.problems.find((line) => line.startsWith(`groups.${position}:`));
    expect(about(1)).toMatch(/word ID does not exist.*w_9999/);
    expect(about(2)).toMatch(/w_0009|does not hold/);
    expect(about(4)).toMatch(/overlaps/);
    expect(about(5)).toMatch(/no such image|image_2|UUID/i);
    expect(about(6)).toMatch(/wrong_result/);
    expect(about(7)).toMatch(/html/);
    expect(about(8)).toMatch(/captions group may only use/);
    expect(about(9)).toMatch(/needs a group/);
    expect(about(10)).toMatch(/more than half/);
  });

  it("has nothing to offer for no JSON, another shape or an empty plan", () => {
    for (const text of ["", "I cannot do that.", '{"summary":"x","groups":[{"kind":"cut"', "[]", '{"operations":[]}']) {
      const reading = readPlan(text, context);
      expect(reading.summary, text).toBeNull();
      expect(reading.problems, text).toHaveLength(1);
    }
    expect(read([])).toEqual({ summary: "An edit", groups: [], problems: [], dropped: 0 });
  });

  it("never holds more than the limits of one patch", () => {
    const one = { op: "set_word_emphasis", wordIds: ["w_0001"], emphasis: "none" };
    const plan = read([group("captions", Array(20).fill(one)), group("captions", Array(6).fill(one)), group("captions", Array(5).fill(one))]);
    expect(plan.groups.map(({ id }) => id)).toEqual(["g1", "g3"]);
    expect(plan.problems[0]).toMatch(/at most 25 operations/);
  });
});

describe("cuts", () => {
  const uncertain = (from: number, to: number, where = context) => read([group("cut", [cut(from, to)])], where).groups[0]?.uncertain;

  it("trusts a retake, and leaves every loss of meaning to the user", () => {
    expect(uncertain(8, 11)).toBe(false); // "It took me forty," is said again.
    expect(uncertain(5, 7)).toBe(true); // "Every single week."
    expect(uncertain(19, 23)).toBe(true); // "Now it takes ten minutes." has its own figure.
    const no = contextOf(videoOf("I did not want this at all. I did want this at all. So it went."));
    expect(uncertain(1, 7, no)).toBe(true); // Loses the "not".
    const clean = contextOf(videoOf("I want this at last. I want this at last. So it went."));
    expect(uncertain(6, 10, clean)).toBe(false);
  });

  it("does not let a doubtful cut take a scene away", () => {
    // "Every single week." is said once, and a scene is about it.
    const plan = read([group("cut", [cut(5, 7)]), group("scene", [scene(5, 7)]), group("scene", [scene(28, 32)], { needs: [0] })]);
    expect(plan).toMatchObject({ problems: [], groups: [{ id: "g1", uncertain: true }, { id: "g2" }, { id: "g3" }] });
    expect(firstChoice(plan.groups)).toEqual(new Set(["g2"]));
    expect(withNeeds(plan.groups, new Set(), "g3")).toEqual(new Set(["g3", "g1"]));
    const accept = (...chosen: string[]) =>
      applyGroups(context, { summary: "An edit", groups: plan.groups }, new Set(chosen)).result.ok;
    expect([accept("g2"), accept("g1", "g3"), accept("g1", "g2")]).toEqual([true, true, false]);
  });

  it("refuses words whose time was guessed or that the user kept", () => {
    const guessed = contextOf(videoOf("It took me it took me years to learn.", ({ id }) => (id === "w_0002" ? { timing: "interpolated" } : {})));
    expect(read([group("cut", [cut(1, 3)])], guessed)).toMatchObject({ groups: [], problems: [/estimated time/] });
    const kept = { ...context, edl: { ...context.edl, words: context.edl.words.map((word) => (word.id === "w_0008" ? { ...word, userSet: ["deleted" as const] } : word)) } };
    expect(read([group("cut", [cut(8, 11)])], kept)).toMatchObject({ groups: [], problems: [/user chose/] });
  });
});

describe("an accepted part of a plan", () => {
  const plan: Plan = {
    summary: "An edit",
    dropped: 0,
    groups: read([
      group("cut", [cut(8, 11)]),
      group("scene", [scene(1, 4)]),
      group("scene", [scene(12, 18)]),
      group("scene", [scene(28, 32, { returnsTo: "group:1" })]),
    ]).groups,
  };
  const apply = (...accepted: string[]) => {
    const { result } = applyGroups(context, plan, new Set(accepted));
    if (!result.ok) throw new Error(result.error.message);
    return result.edl;
  };

  it("keeps the IDs of scenes and forgets a skipped one", () => {
    expect(apply("g1", "g2", "g3", "g4").scenes).toMatchObject([
      { id: "scene_p_1", returnsTo: null }, { id: "scene_p_2" }, { id: "scene_p_3", returnsTo: "scene_p_1" },
    ]);
    expect(apply("g3", "g4").scenes).toMatchObject([{ id: "scene_p_2" }, { id: "scene_p_3", returnsTo: null }]);
    expect(toPatch(plan, new Set(["g1", "g4"])).operationIndexes).toEqual([0, 3]);
    expect(groupAt(plan.groups, 3)?.id).toBe("g4");
    expect(groupAt(plan.groups, null)).toBeUndefined();
  });

  it("changes one scene without a model", () => {
    const [, first] = plan.groups as [unknown, Plan["groups"][number]];
    expect(sceneOf(changeScene(first, { change: "speaker_only" })!)).toMatchObject({ layout: "speaker", elements: [], reveals: [] });
    expect(sceneOf(changeScene(first, { change: "speaker_corner" })!)).toMatchObject({ layout: "corner", elements: [{ kind: "paper_stack" }] });
    expect(sceneOf(changeScene(first, { change: "swap_asset", assetId: IMAGE.id })!)).toMatchObject({
      elements: [{ kind: "asset", assetId: IMAGE.id, treatment: "stack" }],
    });
    const speaker = changeScene(first, { change: "speaker_only" })!;
    expect(changeScene(speaker, { change: "speaker_corner" })).toBeNull();
    expect(changeScene(speaker, { change: "swap_asset", assetId: IMAGE.id })).toBeNull();
    expect(changeScene(plan.groups[0]!, { change: "speaker_only" })).toBeNull();
    // The plan itself never changes.
    expect(sceneOf(first)).toMatchObject({ layout: "split" });
  });
});

