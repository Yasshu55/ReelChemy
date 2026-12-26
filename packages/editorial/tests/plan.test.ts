import {
  type Analysis,
  compileInitialEdl,
  type EdlV1,
  normalizeWords,
  ORIGINAL_STYLE,
  StyleSchema,
  TRANSITIONS,
  type TranscriptWord,
} from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import {
  applyGroups,
  askForPlan,
  changeScene,
  describePlan,
  describeVideo,
  EVIDENCE_EXAMPLE,
  EXAMPLE,
  estimateTokens,
  firstChoice,
  type Group,
  groupAt,
  keepClips,
  openOnContent,
  type Plan,
  type PlanContext,
  PlanSchema,
  readCorrections,
  readPlan,
  RUBRIC,
  stylePart,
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
const CLIP_ID = "3b9d5e0c-8a55-4c4c-8c1e-6c5b9a1c7e01";
const PROFILES = [
  {
    id: "1d1c1f0e-6c0f-4c55-9d2b-2f4f2f0c9a11", description: "after", width: 1170, height: 2100,
    seen: { shows: "A profile page with one million followers.", marks: [
      { what: "the name", region: { x: 10, y: 4, width: 40, height: 5 } }, { what: "1M followers", region: { x: 40, y: 20, width: 20, height: 6 } },
    ] },
  },
  {
    id: "2d1c1f0e-6c0f-4c55-9d2b-2f4f2f0c9a11", description: "before", width: 1170, height: 2100,
    seen: { shows: "The same profile page with 500K followers.", marks: [{ what: "500K followers", region: { x: 41, y: 21, width: 20, height: 6 } }] },
  },
];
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
/** Another kind than the pile of paper, because no kind comes twice in a row. */
const phrase = (from: number, to: number) => ({ elements: [{ kind: "phrase", version: 1, wordIds: ids(from, to), bigWordIds: [idOf(to)] }] });
const comparison = { kind: "comparison", version: 1, factIds: ["fact_w_0015", "fact_w_0022"], result: { operation: "difference", factId: "fact_w_0025" } };

describe("a style", () => {
  const style = StyleSchema.parse({ id: "calm", name: "Calm", uses: { layouts: ["speaker", "split"], graphics: ["takeaway", "comparison"], handwriting: false, scenesPerMinute: 6 } });
  const styled = { ...context, edl: { ...context.edl, style } };

  it("tells the model its own rules and limits, apart from the question", () => {
    const part = stylePart(style, "# Calm\nNever shout.");
    expect(stylePart(StyleSchema.parse({ ...style }), "# Calm\nNever shout.")).toBe(part);
    expect(part).toContain("# Calm\nNever shout.\nUse only these layouts: speaker, split.\nUse only these kinds of elements: takeaway, comparison.\nUse no handwriting.\nAt most 6 scenes in a minute.");
    const video = describeVideo(styled.edl, styled.analysis, []);
    expect(askForPlan(video, "Calm")).toMatch(/\n\nThe user's wish for this edit:\nCalm$/);
    expect(askForPlan(video, "Calm")).not.toContain("scenes in a minute");
    expect(stylePart(ORIGINAL_STYLE, undefined)).toBe("The style of this video. Where it differs from the general rules, the style counts.");
    expect(stylePart(undefined, undefined)).toBe("");
  });

  it("refuses what it does not have, and writes nothing by hand", () => {
    const { groups, problems } = read([
      group("captions", [{ op: "set_word_lettering", wordIds: ids(1, 2), lettering: "script" }, { op: "set_word_emphasis", wordIds: ids(3, 4), emphasis: "accent" }]),
      group("scene", [scene(1, 7)]),
      group("scene", [scene(8, 26, { layout: "corner", elements: [comparison] })]),
    ], styled);
    expect(groups.map(({ kind, operations }) => [kind, operations.length])).toEqual([["captions", 1]]);
    expect(problems.join("\n")).toMatch(/has no element "paper_stack"[^]*has no layout "corner"\. Use one of these: speaker, split/);
  });
});

describe("a transition", () => {
  const at = [[1, 7], [8, 13], [15, 19], [20, 26]] as const;
  const plan = (...names: unknown[]) =>
    read(names.map((transition, index) => group("scene", [scene(at[index]![0], at[index]![1], { transition, ...(index % 2 ? phrase(at[index]![0], at[index]![0] + 3) : {}) })])));
  const namesOf = (groups: readonly Group[]) => groups.map((one) => sceneOf(one)!.transition);

  it("is kept if it is on the list, and otherwise the scene begins as usual", () => {
    const { groups, problems } = plan("cut", null, "star_wipe", "fade");
    expect(problems).toEqual([]);
    expect(namesOf(groups)).toEqual(["cut", undefined, undefined, "fade"]);
    expect(groups.map((one) => "transition" in sceneOf(one)!)).toEqual([true, false, false, true]);
  });

  it("never moves the whole picture twice in a row", () => {
    expect(namesOf(plan("slide", "zoom", "slide", "cut").groups)).toEqual(["slide", undefined, "slide", "cut"]);
    expect(namesOf(plan("fade", "zoom", "fade", "zoom").groups)).toEqual(["fade", "zoom", "fade", "zoom"]);
  });

  it("goes with the graphic when only the speaker stays, and the critic sees it", () => {
    const { groups, summary, footage } = plan("slide");
    expect(sceneOf(changeScene(groups[0]!, { change: "speaker_only" })!)).not.toHaveProperty("transition");
    const { result } = applyGroups(context, { summary: summary!, groups, footage }, new Set(["g1"]));
    if (!result.ok) throw new Error(result.error.message);
    expect(describePlan(result.edl, groups, []).scenes[0]).toMatchObject({ transition: "slide" });
  });
});

describe("the instructions", () => {
  it("say nothing of sounds, and an answer that still has one works without it", () => {
    expect(SYSTEM).not.toMatch(/"sound"|whoosh|sfx/);
    const reveals = ["thud", "boom", null].map((sound, index) => ({ element: 0, part: index, wordId: ["fact_w_0015", "fact_w_0022", "fact_w_0025"][index]!.slice(5), sound }));
    const { groups, problems } = read([group("scene", [scene(12, 26, { layout: "graphic", elements: [comparison], reveals })])]);
    expect(problems).toEqual([]);
    expect(sceneOf(groups[0]!)!.reveals.map(({ sound }) => sound)).toEqual([null, null, null]);
  });

  it("offer the four transitions by name, and null for the usual one", () => {
    for (const name of TRANSITIONS) expect(SYSTEM).toContain(`  - ${name}: `);
    expect(SYSTEM).toContain('"transition":{"type":["string","null"],"enum":["cut","fade","slide","zoom",null]}');
    expect(SYSTEM).not.toMatch(/"required":\[[^\]]*"transition"/);
  });

  it("shows an example that works", () => {
    const video = videoOf(
      "Running wrecked my knees. I used to, I used to run twenty miles a week. Now I run eight miles. And I never, never felt better.",
    );
    const text = JSON.stringify(EXAMPLE.answer).replace(/\bw_(\d+)\b|fact_w_(\d+)\b/g, (all, word: string, fact: string) =>
      word ? idOf(Number(word)) : fact ? `fact_${idOf(Number(fact))}` : all,
    );
    const reading = readPlan(text, contextOf(video, { images: [], newClipId: () => CLIP_ID }));
    expect(reading.problems).toEqual([]);
    expect(reading.groups.map(({ kind, uncertain }) => [kind, uncertain])).toEqual([
      ["cut", false], ["captions", false], ["scene", false], ["scene", false], ["scene", false],
    ]);
    expect(reading.footage).toEqual([{ assetId: CLIP_ID, search: "runner legs on road", named: false }]);
    // It also shows the video in the words of describeVideo.
    const shown = describeVideo(video.edl, video.analysis, []) as typeof EXAMPLE.video;
    expect(shown.lines.map(({ words }) => words.filter(([id]) => String(id).startsWith("w")).map(([, word]) => word))).toEqual(
      EXAMPLE.video.lines.map(({ words }) => words.filter(([id]) => String(id).startsWith("w")).map(([, word]) => word)),
    );
    expect(shown.facts.map(({ value, unit }) => [value, unit])).toEqual(EXAMPLE.video.facts.map(({ value, unit }) => [value, unit]));
  });

  it("shows an example with evidence that works", () => {
    const video = videoOf("Last June I had 500K followers. Today it is one million.");
    const text = JSON.stringify(EVIDENCE_EXAMPLE.answer).replace(/\bw_(\d+)\b/g, (_, word: string) => idOf(Number(word)));
    const reading = readPlan(text, contextOf(video, { images: PROFILES }));
    expect(reading.problems).toEqual([]);
    const element = sceneOf(reading.groups[0]!)?.elements[0];
    expect(element).toEqual({
      kind: "evidence",
      version: 1,
      pictures: [
        { assetId: PROFILES[1]!.id, mark: { region: PROFILES[1]!.seen.marks[0]!.region, as: "circle" } },
        { assetId: PROFILES[0]!.id, mark: { region: PROFILES[0]!.seen.marks[1]!.region, as: "circle" } },
      ],
    });
    const shown = describeVideo(video.edl, video.analysis, PROFILES);
    expect(shown.images).toEqual(EVIDENCE_EXAMPLE.video.images);
    expect(shown.facts.map(({ value, unit }) => [value, unit])).toEqual(EVIDENCE_EXAMPLE.video.facts.map(({ value, unit }) => [value, unit]));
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
    expect(estimateTokens(input)).toBeLessThan(20_000);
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

describe("the elements of a scene", () => {
  const one = (element: object, more: object = {}, where = context) => read([group("scene", [scene(12, 27, { layout: "corner", elements: [{ version: 1, ...element }], ...more })])], where);
  const elementOf = (reading: ReturnType<typeof one>) => sceneOf(reading.groups[0]!)?.elements[0];

  it("invents no spot on an image, and drops the reveal of a mark that is none", () => {
    const evidence = { kind: "evidence", pictures: [{ assetId: "image_2", mark: { name: "mark_7", as: "circle" } }] };
    const reading = one(evidence, { reveals: [{ element: 0, part: 1, wordId: "w_0015", sound: "pen" }] }, { ...context, images: PROFILES });
    expect(reading.problems).toEqual([]);
    expect(elementOf(reading)).toMatchObject({ pictures: [{ assetId: PROFILES[1]!.id, mark: null }] });
    expect(sceneOf(reading.groups[0]!)?.reveals).toEqual([]);
    expect(one({ kind: "evidence", pictures: [{ assetId: "image_9", mark: null }] }).problems[0]).toMatch(/no such image/);
  });

  it("finds the words of lists and labels by their text, and draws squares only for a share", () => {
    const rows = [{ says: "forty minutes per batch.", wordIds: ["w_0001"] }, { says: "ten minutes.", wordIds: ["w_0001"], struck: true }];
    expect(elementOf(one({ kind: "list", style: "bullets", rows }))).toMatchObject({
      rows: [{ wordIds: ids(15, 18), struck: false }, { wordIds: ids(22, 23), struck: true }],
    });
    const figure = { kind: "figure", factId: "fact_w_0025", grid: true, labelSays: "minutes saved.", labelWordIds: ["w_0001"] };
    expect(elementOf(one(figure))).toEqual({ kind: "figure", version: 1, factId: "fact_w_0025", grid: false, labelWordIds: ids(26, 27) });
  });

  it("asks for a clip only where that is possible, and lets the layout say its size", () => {
    const clip = { kind: "clip", assetId: null, search: "stack of invoices", named: false };
    const cover = { ...scene(1, 7, { layout: "cover", elements: [clip] }) };
    expect(read([group("scene", [cover])]).groups).toEqual([]);
    const where = { ...context, newClipId: () => CLIP_ID };
    const reading = read([group("scene", [cover])], where);
    expect(reading.problems).toEqual([]);
    expect(elementOf(reading)).toEqual({ kind: "clip", version: 1, assetId: CLIP_ID, treatment: "full" });
    expect(reading.footage).toEqual([{ assetId: CLIP_ID, search: "stack of invoices", named: false }]);
    expect(elementOf(one(clip, {}, where))).toMatchObject({ treatment: "photo" });
    // The clip of an idea that was refused is not looked for.
    expect(read([group("scene", [scene(1, 7, { layout: "cover", elements: [clip], framing: { move: "hold", wordId: "w_9999" } })])], where).footage).toEqual([]);
  });

  it("lets up to three clips share the picture, each with its words, and does without one that is not found", () => {
    let count = 0;
    const where = { ...context, newClipId: () => CLIP_ID.replace(/.$/, String((count += 1))) };
    const clip = (search: string, says: string | null) => ({ kind: "clip", assetId: null, search, named: false, labelSays: says, labelWordIds: says ? [idOf(1)] : null });
    const clips = [clip("stack of invoices", "Invoices"), clip("sunset over city", "my evenings."), clip("wall calendar", null)];
    const reveals = clips.map((_, element) => ({ element, part: 0, wordId: idOf([1, 3, 5][element]!), sound: null }));
    const reading = read([group("scene", [scene(1, 7, { layout: "cover", elements: clips, reveals })])], where);
    expect(reading.problems).toEqual([]);
    const [found] = reading.groups;
    expect(sceneOf(found!)!.elements).toEqual([
      { kind: "clip", version: 1, assetId: expect.any(String), treatment: "full", labelWordIds: ids(1, 1) },
      { kind: "clip", version: 1, assetId: expect.any(String), treatment: "full", labelWordIds: ids(3, 4) },
      { kind: "clip", version: 1, assetId: expect.any(String), treatment: "full" },
    ]);
    expect(reading.footage).toHaveLength(3);

    const [first, second, third] = reading.footage.map(({ assetId }) => assetId);
    const kept = sceneOf(keepClips(found!, (assetId) => assetId !== first))!;
    expect(kept.elements.map((element) => (element.kind === "clip" ? element.assetId : null))).toEqual([second, third]);
    expect(kept.reveals.map(({ element, wordId }) => [element, wordId])).toEqual([[0, idOf(3)], [1, idOf(5)]]);
    expect(keepClips(found!, () => false)).toBe(found);

    // Next to the speaker they are photos without words on them.
    expect(sceneOf(changeScene(found!, { change: "speaker_corner" })!)!.elements[0]).toEqual({ kind: "clip", version: 1, assetId: first, treatment: "photo" });
    const four = [...clips, clip("office desk", null)];
    expect(read([group("scene", [scene(1, 7, { layout: "cover", elements: four })])], where).groups).toEqual([]);
  });

  it("refuses a graphic that hides the speaker for long", () => {
    const paper = [{ kind: "paper_stack", version: 1 }];
    expect(read([group("scene", [scene(1, 32, { layout: "graphic", elements: paper })])]).problems[0]).toMatch(/out of sight/);
  });

  it("puts another image into a clip or a single piece of evidence, without the old mark", () => {
    const { groups } = one({ kind: "evidence", pictures: [{ assetId: "image_1", mark: { name: "mark_1", as: "circle" } }] }, {
      reveals: [{ element: 0, part: 0, wordId: "w_0012", sound: null }, { element: 0, part: 1, wordId: "w_0015", sound: "pen" }],
    }, { ...context, images: PROFILES });
    const changed = sceneOf(changeScene(groups[0]!, { change: "swap_asset", assetId: IMAGE.id })!)!;
    expect(changed.elements).toEqual([{ kind: "evidence", version: 1, pictures: [{ assetId: IMAGE.id, mark: null }] }]);
    expect(changed.reveals).toHaveLength(1);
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
      group("scene", [scene(28, 32, phrase(28, 32))], { needs: [7] }),
      group("captions", [{ op: "set_word_emphasis", wordIds: [...ids(1, 4), ...ids(6, 7), ...ids(12, 16), ...ids(20, 23), ...ids(25, 27), ...ids(29, 32)], emphasis: "accent" }]),
      group("scene", [{ op: "set_speaker_focus", focus: { x: 1, y: 1 } }]),
      "nonsense",
    ]);
    // The tenth works without the idea it named, so it stays.
    expect(plan.groups.map(({ id }) => id)).toEqual(["g1", "g4", "g10"]);
    expect(plan.dropped).toBe(10);
    expect(plan.problems).toHaveLength(10);
    expect(plan.refused.toSorted((a, b) => a - b)).toEqual([1, 2, 4, 5, 6, 7, 8, 10, 11, 12]);
    const about = (position: number) => plan.problems.find((line) => line.startsWith(`groups.${position}:`));
    expect(about(1)).toMatch(/not the ID of a word.*w_9999/);
    expect(about(2)).toMatch(/w_0009|does not hold/);
    expect(about(4)).toMatch(/overlaps/);
    expect(about(5)).toMatch(/no such image|image_2|UUID/i);
    expect(about(6)).toMatch(/wrong_result/);
    expect(about(7)).toMatch(/html/);
    expect(about(8)).toMatch(/captions group may only use/);
    expect(about(10)).toMatch(/more than half/);
  });

  it("has nothing to offer for no JSON, another shape or an empty plan", () => {
    for (const text of ["", "I cannot do that.", '{"summary":"x","groups":[{"kind":"cut"', "[]", '{"operations":[]}']) {
      const reading = readPlan(text, context);
      expect(reading.summary, text).toBeNull();
      expect(reading.problems, text).toHaveLength(1);
    }
    expect(read([])).toEqual({ summary: "An edit", groups: [], footage: [], graphics: [], problems: [], dropped: 0, refused: [], dull: [] });
  });

  it("never holds more than the limits of one patch", () => {
    const one = { op: "toggle_words_deleted", wordIds: ["w_0001"], deleted: false };
    const plan = read([group("cut", Array(35).fill(one)), group("cut", Array(6).fill(one)), group("cut", Array(5).fill(one))]);
    expect(plan.groups.map(({ id }) => id)).toEqual(["g1", "g3"]);
    expect(plan.problems[0]).toMatch(/at most 40 operations/);
  });
});

describe("what real models get wrong", () => {
  const speaker = (from: number, to: number, more: object = {}) => scene(from, to, { layout: "speaker", elements: [], ...more });
  const takeaway = (wordIds: string[], says?: string) => ({ kind: "takeaway", version: 1, wordIds, ...(says ? { says } : {}) });
  const captions = (...operations: object[]) => read([group("captions", operations)]).groups[0]?.operations;
  const accent = (wordIds: string[], more: object = {}) => ({ op: "set_word_emphasis", wordIds, emphasis: "accent", ...more });

  it("believes the words it copied more than their IDs", () => {
    // "forty" is said twice. The place nearest to the ID is meant.
    expect(captions(accent(["w_0014"], { says: "Forty minutes" }))).toEqual([accent(ids(15, 16))]);
    expect(captions(accent(["w_0008"], { says: "forty" }))).toEqual([accent(["w_0011"])]);
    // What nobody says does not count.
    expect(captions(accent(["w_0004"], { says: "ninety percent" }))).toEqual([accent(["w_0004"])]);
    const { groups, problems } = read([group("scene", [speaker(28, 32, { elements: [takeaway(["w_0032"], "my evenings back")] })])]);
    expect(problems).toEqual([]);
    expect(sceneOf(groups[0]!)?.elements).toEqual([takeaway(ids(30, 32))]);
  });

  it("joins one operation for each phrase, and leaves out whole sentences", () => {
    expect(captions(
      accent(["w_0004"]), accent(ids(12, 18)), accent(["w_0027"]),
      { op: "set_word_emphasis", wordIds: ids(12, 18), emphasis: "none" },
    )).toEqual([{ op: "set_word_emphasis", wordIds: ids(12, 18), emphasis: "none" }, accent(["w_0004", "w_0027"])]);
    expect(read([group("captions", [accent(ids(12, 18))])])).toMatchObject({ groups: [], problems: [/phrases of 1 to 4 words/] });
  });

  it("opens a page just before the first thing on it, so that it never stands empty", () => {
    const words = videoOf(Array.from({ length: 24 }, (_, i) => `word${i}`).join(" ")).edl.words;
    const id = (index: number) => words[index]!.id;
    const page = (elements: object[], more: object = {}) => ({
      firstWordId: id(0), lastWordId: id(19), layout: "split", framing: { move: "hold", wordId: null }, elements, reveals: [], ...more,
    });
    const icons = (...at: number[]) => ({ kind: "icons", version: 1, rows: at.map((index) => ({ wordIds: [id(index)], icon: "people" })) });
    const opens = (scene: Record<string, unknown>, from = words) => openOnContent(scene, from).firstWordId;
    expect(opens(page([icons(11, 14)]))).toBe(id(10));
    // What is there from the start needs no other start.
    expect(opens(page([icons(0, 11)]))).toBe(id(0));
    // The earliest thing counts, whichever element it is in, and a reveal decides over the words.
    expect(opens(page([icons(11), icons(6)]))).toBe(id(5));
    expect(opens(page([icons(11)], { reveals: [{ element: 0, part: 0, wordId: id(4), sound: null }] }))).toBe(id(3));
    // Enough of the page is left to read it.
    expect(opens(page([icons(18)]))).toBe(id(14));
    // It never opens on a removed word, and a movement stays inside its scene.
    expect(opens(page([icons(11)]), words.map((word, index) => (index === 10 ? { ...word, deleted: true } : word)))).toBe(id(11));
    expect(openOnContent(page([icons(11)], { framing: { move: "push", wordId: id(2) } }), words).framing).toEqual({ move: "push", wordId: id(10) });
  });

  it("moves a scene that misses a sentence by a few words, but never away from its words", () => {
    const ends = (one: object) => {
      const found = sceneOf(read([group("scene", [one])]).groups[0]!)!;
      return [found.firstWordId, found.lastWordId];
    };
    expect(ends(scene(11, 17))).toEqual(["w_0012", "w_0018"]);
    expect(ends(scene(20, 24))).toEqual(["w_0019", "w_0027"]);
    expect(ends(scene(10, 18))).toEqual(["w_0012", "w_0018"]);
    expect(ends(scene(10, 18, { reveals: [{ element: 0, part: 0, wordId: "w_0010", sound: null }] }))).toEqual(["w_0010", "w_0018"]);
  });

  it("drops reveals of parts that do not exist or that appear twice", () => {
    const reveal = (element: number, part: number, wordId: string) => ({ element, part, wordId, sound: null });
    const reveals = [reveal(0, 0, "w_0014"), reveal(0, 0, "w_0015"), reveal(0, 1, "w_0016"), reveal(3, 0, "w_0017")];
    const { groups, problems } = read([group("scene", [scene(12, 18, { reveals })])]);
    expect(problems).toEqual([]);
    expect(sceneOf(groups[0]!)?.reveals).toEqual([reveals[0]]);
  });

  it("lays words alone over the speaker, not beside an empty page", () => {
    const layoutOf = (elements: object[]) => sceneOf(read([group("scene", [scene(12, 18, { elements })])]).groups[0]!)?.layout;
    expect(layoutOf([takeaway(ids(15, 16))])).toBe("speaker");
    expect(layoutOf([{ kind: "paper_stack", version: 1 }, takeaway(ids(15, 16))])).toBe("split");
  });

  it("refuses scattered words as a takeaway, and passes over a scene that shows nothing new", () => {
    const plan = read([
      group("scene", [speaker(12, 18, { elements: [takeaway(["w_0013", "w_0016"])] })]),
      group("scene", [speaker(28, 32)]),
    ]);
    expect(plan).toMatchObject({ groups: [], dropped: 1, problems: [/^groups\.0: .*follow each other/] });
  });

  it("puts corrected ideas next to the good ones", () => {
    const first = read([group("scene", [scene(5, 7)]), group("cut", [cut(19, 20)]), group("scene", [speaker(28, 32, { elements: [takeaway(["w_0028", "w_0032"])] })])]);
    expect(first).toMatchObject({ groups: [{ id: "g1" }], refused: [1, 2] });
    const correct = (groups: unknown[]) => readCorrections(JSON.stringify({ summary: "Fixed", groups }), context, first);
    const fixed = group("scene", [speaker(28, 32, { elements: [takeaway(ids(30, 32))] })]);
    const both = correct([group("cut", [cut(8, 11)], { needs: [0] }), fixed]);
    expect(both).toMatchObject({ summary: "An edit", dropped: 0, problems: [] });
    expect(both.groups.map(({ id, kind, needs }) => [id, kind, needs])).toEqual([["g2", "cut", []], ["g1", "scene", []], ["g3", "scene", []]]);
    expect(correct([fixed])).toMatchObject({ dropped: 1, groups: [{ id: "g1" }, { kind: "scene" }] });
    expect(correct([])).toMatchObject({ dropped: 2, groups: [{ id: "g1" }] });
    // Some answer with the whole plan again. It counts if it is not worse.
    expect(correct([group("scene", [scene(5, 7)]), group("cut", [cut(8, 11)]), fixed])).toMatchObject({ summary: "An edit", dropped: 0, groups: [{}, {}, {}] });
    expect(correct([cut(1, 2), cut(1, 2), cut(1, 2)])).toBe(first);
    expect(readCorrections("Sorry", context, first)).toBe(first);
  });
});

describe("variety", () => {
  // 11 words a sentence, 5.3 seconds each.
  const long = contextOf(videoOf(Array(16).fill("one two three four five six seven eight nine ten eleven.").join(" ")));
  const start = (sentence: number) => sentence * 11 + 1;
  const rows = (from: number, more: object = {}) => [{ wordIds: ids(from, from + 1), ...more }, { wordIds: ids(from + 4, from + 5), ...more }];
  const of: Record<string, (from: number) => object> = {
    takeaway: (from) => ({ kind: "takeaway", version: 1, wordIds: ids(from, from + 2) }),
    phrase: (from) => ({ kind: "phrase", version: 1, wordIds: ids(from, from + 5), bigWordIds: ids(from + 1, from + 1) }),
    list: (from) => ({ kind: "list", version: 1, style: "bullets", rows: rows(from) }),
    steps: (from) => ({ kind: "steps", version: 1, form: "chain", rows: rows(from) }),
    chat: (from) => ({ kind: "chat", version: 1, rows: rows(from, { side: "left" }) }),
    icons: (from) => ({ kind: "icons", version: 1, rows: rows(from, { icon: "idea" }) }),
    giant: (from) => ({ kind: "giant", version: 1, wordIds: ids(from, from) }),
    chapter: (from) => ({ kind: "chapter", version: 1, unit: null, wordIds: ids(from, from + 2) }),
    clip: () => ({ kind: "clip", version: 1, assetId: "image_1" }),
  };
  const show = (sentence: number, kind: string) => group("scene", [scene(start(sentence), start(sentence) + 10, { elements: [of[kind]!(start(sentence))] })]);
  const kindsOf = (groups: readonly { operations: Plan["groups"][number]["operations"] }[]) => groups.map((one) => sceneOf(one)?.elements[0]?.kind);

  it("never shows the same kind twice in a row, whatever the order of the ideas", () => {
    const plan = read([show(0, "steps"), show(4, "steps"), show(2, "phrase"), show(6, "steps")], long);
    expect(plan.refused).toEqual([1]);
    expect(plan.problems[0]).toMatch(/shows a "steps" too/);
    expect(read([show(0, "steps"), show(2, "phrase"), show(4, "steps")], long).problems).toEqual([]);
  });

  it("does not count a takeaway that only goes with another graphic", () => {
    const both = group("scene", [scene(1, 11, { elements: [of.steps!(1), of.takeaway!(7)] })]);
    expect(read([both, show(2, "takeaway")], long).problems).toEqual([]);
    expect(read([show(0, "takeaway"), show(2, "takeaway")], long).refused).toEqual([1]);
    expect(read([both, show(2, "steps")], long).refused).toEqual([1]);
  });

  it("allows two clips in a row, and not three", () => {
    const plan = read([show(0, "clip"), show(2, "clip"), show(4, "clip"), show(6, "phrase")], long);
    expect(plan.refused).toEqual([2]);
  });

  it("refuses words that are gone before anyone can read them, but not a picture", () => {
    // Three words are 1.2 seconds.
    expect(read([group("scene", [scene(1, 3, phrase(1, 3))])], long).problems).toEqual([expect.stringMatching(/less than 1.5 seconds/)]);
    expect(read([group("scene", [scene(1, 3)])], long).problems).toEqual([]);
    const words = scene(1, 3, { layout: "speaker", framing: { move: "push_in", wordId: null }, elements: [{ kind: "takeaway", version: 1, wordIds: ids(1, 2) }] });
    expect(read([group("scene", [words])], long).problems).toEqual([]);
  });

  it("allows one list in a minute", () => {
    const plan = read([show(0, "list"), show(2, "phrase"), show(4, "list"), show(6, "steps"), show(15, "list")], long);
    expect(plan.refused).toEqual([2]);
    expect(plan.problems[0]).toMatch(/less than a minute/);
  });

  it("keeps giant words rare", () => {
    // A sentence takes between 4.4 and 5.3 seconds, as pauses are cut.
    const plan = read([show(0, "giant"), show(1, "phrase"), show(2, "giant"), show(4, "giant"), show(6, "steps")], long);
    expect(plan.refused).toEqual([2]);
    expect(plan.problems[0]).toMatch(/less than 15 seconds/);
  });

  it("puts giant words alone with the speaker, and refuses what would not be giant", () => {
    const beside = group("scene", [scene(1, 11, { layout: "split", elements: [of.takeaway!(7), of.giant!(1)], reveals: [{ element: 0, part: 0, wordId: "w_0008", sound: null }] })]);
    const [tidy] = read([beside], long).groups;
    expect(sceneOf(tidy!)).toMatchObject({ layout: "speaker", reveals: [], elements: [{ kind: "giant" }] });
    // "seven eight nine" has 16 letters with its spaces.
    const wide = group("scene", [scene(1, 11, { layout: "speaker", elements: [{ kind: "giant", version: 1, wordIds: ids(7, 9) }] })]);
    expect(read([wide], long).problems).toEqual([expect.stringMatching(/at most 14 letters/)]);
  });

  it("puts a chapter alone on the page, and keeps chapters apart and short", () => {
    const beside = group("scene", [scene(1, 11, { layout: "split", heading: "Parts", elements: [of.steps!(1), { kind: "chapter", version: 1, unit: "tip", wordIds: ids(3, 5) }] })]);
    const [tidy] = read([beside], long).groups;
    expect(sceneOf(tidy!)).toMatchObject({ layout: "graphic", reveals: [], elements: [{ kind: "chapter", unit: "tip" }] });
    const close = read([show(0, "chapter"), show(1, "phrase"), show(2, "chapter"), show(4, "chapter")], long);
    expect(close.problems).toEqual([]);
    const crowded = group("scene", [scene(12, 14, { layout: "graphic", elements: [of.chapter!(12)], lastWordId: idOf(16) })]);
    const next = group("scene", [scene(17, 22, phrase(17, 22))]);
    const after = group("scene", [scene(23, 33, { layout: "graphic", elements: [of.chapter!(23)] })]);
    expect(read([crowded, next, after], long).problems).toEqual([expect.stringMatching(/less than 8 seconds/)]);
    const wordy = contextOf(videoOf("Understanding responsibilities notwithstanding circumstances is a very hard thing to do."));
    expect(read([group("scene", [scene(1, 11, { layout: "graphic", elements: [of.chapter!(1)] })])], wordy).problems).toEqual([expect.stringMatching(/at most 40 letters/)]);
  });

  it("asks once for more kinds, and keeps the idea if none comes", () => {
    const answer = [show(0, "takeaway"), show(2, "phrase"), show(4, "takeaway"), show(6, "phrase"), show(8, "takeaway")];
    const first = read(answer, long);
    expect(first).toMatchObject({ dropped: 0, refused: [], dull: [2, 3] });
    expect(first.groups).toHaveLength(5);
    expect(first.problems[0]).toMatch(/^groups\.2: this works, but the video shows only takeaway, phrase/);
    const correct = (groups: unknown[]) => readCorrections(JSON.stringify({ summary: "Fixed", groups }), long, first);
    const better = correct([show(4, "chat"), show(6, "icons")]);
    expect(kindsOf(better.groups)).toEqual(["takeaway", "phrase", "chat", "icons", "takeaway"]);
    expect(better).toMatchObject({ dropped: 0, problems: [] });
    expect(kindsOf(correct([show(4, "chat")]).groups)).toEqual(["takeaway", "phrase", "chat", "phrase", "takeaway"]);
    expect(kindsOf(correct([]).groups)).toEqual(["takeaway", "phrase", "takeaway", "phrase", "takeaway"]);
    // Four kinds, or a short video, are fine as they are.
    expect(read([show(0, "takeaway"), show(2, "phrase"), show(4, "chat"), show(6, "icons"), show(8, "phrase")], long).dull).toEqual([]);
  });

  it("finds the words of every row, and puts a graphic beside the speaker and not on the face", () => {
    const { groups, problems } = read([group("scene", [scene(19, 27, { layout: "speaker", elements: [
      { kind: "contrast", rows: [{ says: "forty minutes", wordIds: ["w_0012"] }, { says: "ten minutes", wordIds: ["w_0022"], rejected: true }] },
    ] })])]);
    expect(problems).toEqual([expect.stringMatching(/outside the scene/)]);
    expect(groups).toEqual([]);
    const fixed = read([group("scene", [scene(12, 27, { layout: "speaker", elements: [
      { kind: "contrast", rows: [{ says: "forty minutes", wordIds: ["w_0012"] }, { says: "ten minutes", wordIds: ["w_0022"], rejected: true }] },
    ] })])]);
    expect(sceneOf(fixed.groups[0]!)).toMatchObject({ layout: "split", elements: [{ rows: [{ wordIds: ids(15, 16), line: null, rejected: false }, { wordIds: ids(22, 23), rejected: true }] }] });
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

  it("never offers a cut that leaves half a sentence", () => {
    // "Now it" and "saved. I got my" say nothing twice.
    for (const [from, to] of [[19, 20], [27, 31]] as const) {
      expect(read([group("cut", [cut(from, to)])])).toMatchObject({ groups: [], problems: [/half a sentence/], refused: [0] });
    }
    // Without punctuation nobody knows where a sentence ends, so the user decides.
    const plain = contextOf(videoOf("one two three four five six seven eight nine ten"));
    expect(uncertain(3, 5, plain)).toBe(true);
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
      group("scene", [scene(12, 18, phrase(12, 18))]),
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

