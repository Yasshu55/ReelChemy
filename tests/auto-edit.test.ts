// Scenes, lettering, figures and protected choices in the edit format, on the
// invoice clip. The decisions are those of tests/fixtures/invoices.ts, made by
// hand here as a proposal would make them.
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Analysis,
  applyPatch,
  buildSchedule,
  compileInitialEdl,
  type EdlV1,
  EdlV1Schema,
  extractFacts,
  gapId,
  type PatchContext,
  placeWord,
  type SceneStatus,
  sceneStatus,
} from "../packages/edl/src/index.ts";
import { decisions, idsOf, ingestInvoices, words } from "./fixtures/invoices.ts";
import legacy from "./fixtures/legacy-edl.json" with { type: "json" };

let analysis: Analysis;
let initial: EdlV1;
let base: EdlV1; // without the abandoned take
beforeAll(async () => {
  ({ analysis } = await ingestInvoices());
  initial = freeze(compileInitialEdl(words, analysis));
  base = apply(initial, [cut(decisions.remove)]);
}, 60_000);

/** Fails the test if the reducer writes to anything it was given. */
function freeze<T>(value: T): T {
  if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
  return value;
}
const run = (edl: EdlV1, operations: unknown[], context?: PatchContext, requestId = "r1") =>
  applyPatch(edl, freeze({ summary: "Edit", operations }), analysis, requestId, context);
function apply(edl: EdlV1, operations: unknown[], context?: PatchContext, requestId?: string): EdlV1 {
  const result = run(edl, operations, context, requestId);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  // What is saved must read back as itself.
  expect(EdlV1Schema.parse(JSON.parse(JSON.stringify(result.edl)))).toEqual(result.edl);
  return freeze(result.edl);
}
/** [code, operation index, reference]. The document must stay as it was. */
function refusal(edl: EdlV1, operations: unknown[], context?: PatchContext) {
  const before = JSON.stringify(edl);
  const result = run(edl, operations, context);
  if (result.ok) throw new Error("expected the patch to be refused");
  expect(JSON.stringify(edl)).toBe(before);
  return [result.error.code, result.error.operationIndex, result.error.reference];
}

const cut = (wordIds: readonly string[], deleted = true) => ({ op: "toggle_words_deleted", wordIds, deleted });
const retype = (wordId: string, text: string) => ({ op: "update_word_text", wordId, text });
const factId = ({ wordIds }: { wordIds: readonly string[] }) => `fact_${wordIds[0]}`;
const { before, after, saved } = decisions.facts;
const [BEFORE, AFTER, SAVED] = [before, after, saved].map(factId) as [string, string, string];
const [forty, ten, thirty] = [before, after, saved].map(({ wordIds }) => wordIds[0]!) as [string, string, string];

const comparison = {
  kind: "comparison",
  version: 1,
  factIds: [BEFORE, AFTER],
  result: { operation: "difference", factId: SAVED },
};
/** The chart from "it took me forty minutes" to "thirty minutes saved". */
const chart = {
  firstWordId: idsOf(3)[0]!,
  lastWordId: idsOf(5).at(-1)!,
  purpose: "Compare the time before and after",
  layout: "graphic",
  framing: { move: "hold", wordId: null },
  heading: "Before and after",
  elements: [comparison],
  reveals: [
    { element: 0, part: 0, wordId: forty, sound: "pop" },
    { element: 0, part: 1, wordId: ten, sound: "pop" },
    { element: 0, part: 2, wordId: thirty, sound: "ding" },
  ],
  returnsTo: null,
};
const opening = {
  ...chart,
  firstWordId: idsOf(0)[0]!,
  lastWordId: idsOf(0).at(-1)!,
  layout: "split",
  heading: null,
  elements: [{ kind: "paper_stack", version: 1 }],
  reveals: [],
};
const closing = { ...opening, firstWordId: idsOf(6)[0]!, lastWordId: idsOf(6).at(-1)! };
const add = (scene: object) => ({ op: "add_scene", scene });
const statusOf = (edl: EdlV1, id = "scene_r1_0") => sceneStatus(edl).get(id)!;
const active = (edl: EdlV1, id?: string) => {
  const status = statusOf(edl, id);
  if (!status.active) throw new Error(JSON.stringify(status));
  return status;
};
const startOf = (edl: EdlV1, wordId: string) =>
  placeWord(buildSchedule(edl.keepSegments), edl.words.find(({ id }) => id === wordId)!)!.startFrame;

describe("a project without Auto Edit", () => {
  it("stays exactly itself, and an ordinary edit adds nothing else", () => {
    const old = legacy as EdlV1;
    expect(EdlV1Schema.parse(old)).toEqual(old);
    const operations = [{ op: "set_word_emphasis", wordIds: ["w_0002"], emphasis: "accent" }];
    const result = applyPatch(old, { summary: "x", operations }, analysis, "r", { requestedBy: "user" });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.edl).toEqual({
      ...old,
      words: old.words.map((word) =>
        word.id === "w_0002" ? { ...word, emphasis: "accent", userSet: ["emphasis"] } : word,
      ),
    });
    expect(sceneStatus(old).size).toBe(0);
  });
});

describe("a new project", () => {
  it("starts in Signature with the settings written out", () => {
    expect(initial.captionStyle).toEqual({
      preset: "signature", positionY: 72, fontSize: 62, wordsPerLine: 4,
      textColor: "#FFFFFF", highlightColor: "#F5A742", uppercase: false,
    });
  });

  it("puts a focus into every sentence, on the words an editor would choose from", () => {
    const focus = initial.words.filter(({ emphasis }) => emphasis !== "none");
    expect(focus.map(({ text }) => text)).toEqual([
      "evenings.", "single", "forty", "minutes", "ten", "minutes.", "thirty", "minutes", "evenings",
    ]);
    expect(focus.map(({ emphasis }) => emphasis)).toEqual(["hook", ...Array(8).fill("accent")]);
    const chosen = new Set<string>(decisions.focus.flat());
    expect(focus.every(({ id }) => chosen.has(id))).toBe(true);
  });
});

describe("the figures of the clip", () => {
  it("are the three an editor would use", () => {
    expect(extractFacts(base.words)).toEqual([
      { id: BEFORE, value: 40, unit: "minute", per: "batch", wordIds: before.wordIds },
      { id: AFTER, value: 10, unit: "minute", per: null, wordIds: after.wordIds },
      { id: SAVED, value: 30, unit: "minute", per: null, wordIds: saved.wordIds },
    ]);
  });

  it("are copied into the document only while a scene uses them", () => {
    const edl = apply(base, [add(chart)]);
    expect(edl.facts).toEqual(extractFacts(base.words));
    const plain = { ...comparison, result: null };
    const smaller = apply(edl, [
      { op: "update_scene", id: "scene_r1_0", patch: { elements: [plain], reveals: chart.reveals.slice(0, 2) } },
    ]);
    expect(smaller.facts?.map(({ id }) => id)).toEqual([BEFORE, AFTER]);
    // Nothing of it is left behind.
    expect(apply(smaller, [{ op: "remove_scene", id: "scene_r1_0" }])).toEqual(base);
  });
});

describe("a scene in time", () => {
  it("starts with its first word and ends where the next visible word begins", () => {
    const edl = apply(base, [add(chart)]);
    expect(active(edl)).toEqual({
      active: true,
      startFrame: startOf(base, chart.firstWordId),
      endFrame: startOf(base, idsOf(6)[0]!),
      framingFrame: startOf(base, chart.firstWordId),
      revealFrames: [forty, ten, thirty].map((id) => startOf(base, id)),
    });
    const last = apply(base, [add(closing)]);
    expect(active(last).endFrame).toBe(buildSchedule(last.keepSegments).durationInFrames);
  });

  it("moves with its words when something before it is cut", () => {
    const edl = apply(base, [add({ ...chart, framing: { move: "punch_in", wordId: ten } })]);
    const shorter = apply(edl, [cut(idsOf(1))]);
    const [was, now] = [active(edl), active(shorter)];
    const shift = startOf(edl, chart.firstWordId) - startOf(shorter, chart.firstWordId);
    expect(shift).toBeGreaterThan(20);
    expect(now).toEqual({
      active: true,
      startFrame: was.startFrame - shift,
      endFrame: was.endFrame - shift,
      framingFrame: was.framingFrame - shift,
      revealFrames: was.revealFrames.map((frame) => frame - shift),
    });
    expect(shorter.scenes).toEqual(edl.scenes);
  });

  it("gets shorter when words inside it are cut that it does not need", () => {
    const edl = apply(base, [add(chart)]);
    const shorter = apply(edl, [cut(idsOf(3, 5, 7))]); // "per batch."
    expect(active(shorter).endFrame).toBeLessThan(active(edl).endFrame);
    expect(active(shorter).revealFrames[2]).toBe(startOf(shorter, thirty));
  });

  it("is stored in the order of the video, whatever the order of the operations", () => {
    const edl = apply(base, [add(closing), add(chart), add(opening)]);
    expect(edl.scenes?.map(({ id }) => id)).toEqual(["scene_r1_2", "scene_r1_1", "scene_r1_0"]);
  });
});

describe("a scene that no longer holds", () => {
  let edl: EdlV1;
  beforeAll(() => {
    edl = apply(base, [add(chart)]);
  });

  it.each<[string, () => unknown, Partial<SceneStatus>]>([
    ["its first word is cut", () => cut([chart.firstWordId]), { reason: "word_removed", reference: chart.firstWordId }],
    ["a figure is cut", () => cut([ten]), { reason: "word_removed", reference: ten }],
    ["the unit of a figure is cut", () => cut([after.wordIds[1]!]), { reason: "word_removed", reference: after.wordIds[1]! }],
    ["a figure is corrected", () => retype(forty, "fifty"), { reason: "figure_changed", reference: BEFORE }],
    ["a unit is corrected", () => retype(after.wordIds[1]!, "hours."), { reason: "figure_changed", reference: AFTER }],
    ["a figure becomes a word", () => retype(ten, "few"), { reason: "figure_changed", reference: AFTER }],
    ["the figure counts something else", () => retype(idsOf(3, 6)[0]!, "week."), { reason: "figure_changed", reference: BEFORE }],
  ])("is inactive but kept when %s, and undoing it brings it back", (_name, operation, status) => {
    const changed = apply(edl, [operation()]);
    expect(statusOf(changed)).toMatchObject({ active: false, ...status });
    expect(changed.scenes).toEqual(edl.scenes);
    expect(changed.facts).toEqual(edl.facts);
    expect(statusOf(edl).active).toBe(true);
  });

  it("is inactive when its words go with a whole segment", () => {
    const { startMs } = words.find(({ id }) => id === ten)!;
    const segment = edl.keepSegments.find((keep) => keep.startMs <= startMs && keep.endMs > startMs)!;
    const changed = apply(edl, [{ op: "set_segment_deleted", segmentId: segment.id, deleted: true }]);
    expect(statusOf(changed)).toMatchObject({ active: false, reason: "word_removed" });
    expect(apply(changed, [{ op: "set_segment_deleted", segmentId: segment.id, deleted: false }])).toEqual(edl);
  });

  it("stays when a figure is only written differently", () => {
    expect(active(apply(edl, [retype(forty, "40")]))).toEqual(active(edl));
  });

  it("does not take the new figure by itself, but by an edit that fits it", () => {
    const changed = apply(edl, [retype(forty, "fifty")]);
    expect(refusal(changed, [{ op: "update_scene", id: "scene_r1_0", patch: { heading: null } }])).toEqual([
      "invalid_scene", 0, "scene_r1_0", // 50 − 10 is not the thirty that is said
    ]);
    const plain = { ...comparison, result: { operation: "difference", factId: null } };
    const fixed = apply(changed, [{ op: "update_scene", id: "scene_r1_0", patch: { elements: [plain] } }]);
    expect(statusOf(fixed).active).toBe(true);
    expect(fixed.facts?.map(({ value }) => value)).toEqual([50, 10]);
  });
});

describe("a refused patch changes nothing", () => {
  const element = (change: object) => ({ ...chart, elements: [{ ...comparison, ...change }] });
  const asset = { kind: "asset", version: 1, assetId: "6f1f0d3e-6a55-4a7f-8a69-0c1d7a5b9e11", treatment: "card" };
  const short = { ...opening, lastWordId: opening.firstWordId };
  const [good, id] = [{ op: "set_silence_threshold", thresholdMs: 300 }, "scene_r1_1"];

  it.each<[string, object, unknown[]]>([
    ["an unknown first word", { ...chart, firstWordId: "no" }, ["unknown_word", 1, "no"]],
    ["an unknown word in a reveal", { ...chart, reveals: [{ ...chart.reveals[0], wordId: "no" }] }, ["unknown_word", 1, "no"]],
    ["an unknown word for the move", { ...chart, framing: { move: "punch_in", wordId: "no" } }, ["unknown_word", 1, "no"]],
    ["a removed word as its end", { ...opening, lastWordId: decisions.remove[0] }, ["invalid_scene", 1, id]],
    ["ends in the wrong order", { ...opening, firstWordId: opening.lastWordId, lastWordId: opening.firstWordId }, ["invalid_scene", 1, id]],
    ["a reveal outside its words", { ...chart, lastWordId: idsOf(4).at(-1)! }, ["invalid_scene", 1, id]],
    ["less than a second", short, ["invalid_scene", 1, id]],
    ["an image that is not ready", { ...opening, elements: [asset] }, ["unknown_asset", 1, asset.assetId]],
    ["a figure nobody says", element({ factIds: [BEFORE, "fact_w_0001"] }), ["unknown_fact", 1, "fact_w_0001"]],
    ["a figure of a removed take", element({ factIds: [BEFORE, `fact_${decisions.remove.at(-1)}`] }), ["unknown_fact", 1, `fact_${decisions.remove.at(-1)}`]],
    ["a result the figures do not give", element({ result: { operation: "sum", factId: SAVED } }), ["invalid_scene", 1, id]],
    ["a result in another unit", element({ result: { operation: "ratio", factId: SAVED } }), ["invalid_scene", 1, id]],
    ["a result before its bars", { ...chart, reveals: chart.reveals.slice(0, 2) }, ["invalid_scene", 1, id]],
    ["an unknown earlier scene", { ...opening, returnsTo: "scene_x" }, ["invalid_scene", 1, id]],
    ["itself as the earlier scene", { ...opening, returnsTo: "op:1" }, ["unknown_scene", 1, "op:1"]],
    ["another kind of operation as the earlier scene", { ...opening, returnsTo: "op:0" }, ["unknown_scene", 1, "op:0"]],
    // The schema refuses these before anything is applied.
    ["a value from the model", element({ values: [40, 10] }), ["invalid_patch", 1, null]],
    ["a time from the model", { ...chart, startMs: 0 }, ["invalid_patch", 1, null]],
    ["code from the model", { ...opening, elements: [{ kind: "html", version: 1, code: "<b>" }] }, ["invalid_patch", 1, null]],
    ["a figure in the heading", { ...chart, heading: "Thirty minutes saved" }, ["invalid_patch", 1, null]],
    ["a chart over the full speaker", { ...chart, layout: "speaker" }, ["invalid_patch", 1, null]],
    ["an empty graphic", { ...opening, layout: "graphic", elements: [] }, ["invalid_patch", 1, null]],
    ["a reveal of a part that is not there", { ...opening, reveals: [{ element: 0, part: 1, wordId: opening.firstWordId, sound: null }] }, ["invalid_patch", 1, null]],
    ["two reveals of one part", { ...chart, reveals: [chart.reveals[0], ...chart.reveals] }, ["invalid_patch", 1, null]],
    ["a bar twice", element({ factIds: [BEFORE, BEFORE] }), ["invalid_patch", 1, null]],
    ["a bar as its own result", element({ result: { operation: "difference", factId: AFTER } }), ["invalid_patch", 1, null]],
  ])("with %s", (_name, scene, expected) => {
    expect(refusal(base, [good, add(scene), good])).toEqual(expected);
  });

  it("when scenes share a word", () => {
    const overlapping = { ...closing, firstWordId: chart.lastWordId };
    expect(refusal(base, [add(chart), add(overlapping)])).toEqual(["invalid_scene", 1, "scene_r1_1"]);
    const edl = apply(base, [add(chart)]);
    expect(refusal(edl, [good, add(overlapping)])[0]).toBe("invalid_scene");
  });

  it("when an update breaks a scene, removes an unknown one or names an unknown gap", () => {
    const edl = apply(base, [add(chart)]);
    expect(refusal(edl, [{ op: "update_scene", id: "scene_r1_0", patch: { layout: "speaker" } }])).toEqual(["invalid_scene", 0, "scene_r1_0"]);
    expect(refusal(edl, [{ op: "update_scene", id: "no", patch: { heading: null } }])).toEqual(["unknown_scene", 0, "no"]);
    expect(refusal(edl, [{ op: "remove_scene", id: "no" }])).toEqual(["unknown_scene", 0, "no"]);
    expect(refusal(edl, [{ op: "set_gap_protected", gapId: "gap_1_2", protected: true }])).toEqual(["unknown_gap", 0, "gap_1_2"]);
  });

  it("when the same patch cuts a word the new scene needs", () => {
    expect(refusal(base, [add(chart), cut([ten])])).toEqual(["unknown_fact", 0, AFTER]);
    expect(refusal(base, [add(opening), cut([opening.lastWordId])])).toEqual(["invalid_scene", 0, "scene_r1_0"]);
  });

  it("when there would be more than twelve sounds", () => {
    const cue = { op: "add_sfx", sfx: { type: "pop", anchorWordId: ten } };
    expect(run(base, [add(chart), ...Array(9).fill(cue)]).ok).toBe(true);
    expect(refusal(base, [add(chart), ...Array(10).fill(cue)])[0]).toBe("invalid_scene");
  });
});

describe("the arithmetic of a chart", () => {
  /** Rewrites what is said, then draws it. */
  const say = (texts: Record<string, string>, change: object = {}) => {
    const operations = Object.entries(texts).map(([wordId, text]) => retype(wordId, text));
    const result = run(base, [...operations, add({ ...chart, elements: [{ ...comparison, ...change }] })]);
    return result.ok ? "ok" : result.error.message.replace("the scene does not hold: ", "");
  };
  const noResult = { result: { operation: "difference", factId: null } };

  it("accepts 40 − 10 = 30, a sum and a ratio when the speaker gives them", () => {
    expect(say({})).toBe("ok");
    expect(say({ [thirty]: "fifty" }, { result: { operation: "sum", factId: SAVED } })).toBe("ok");
    expect(say({ [thirty]: "twenty" })).toBe("wrong_result");
    const times = { [thirty]: "four", [saved.wordIds[1]!]: "times" };
    expect(say(times, { result: { operation: "ratio", factId: SAVED } })).toBe("ok");
    expect(say({ ...times, [thirty]: "three" }, { result: { operation: "ratio", factId: SAVED } })).toBe("wrong_result");
  });

  it("is exact for decimals", () => {
    const sum = { result: { operation: "sum", factId: SAVED } };
    expect(say({ [forty]: "0.1", [ten]: "0.2", [thirty]: "0.3" }, sum)).toBe("ok");
  });

  it("refuses another unit, a missing unit, another thing and a division by zero", () => {
    expect(say({ [after.wordIds[1]!]: "seconds." }, noResult)).toBe("different_units");
    expect(say({ [ten]: "ten,", [forty]: "forty," }, noResult)).toBe("different_units");
    expect(say({ [after.wordIds[1]!]: "minutes a week." }, noResult)).toBe("different_things");
    expect(say({ [ten]: "zero" }, { result: { operation: "ratio", factId: null } })).toBe("division_by_zero");
    expect(say({ [ten]: "-10" }, noResult)).toBe("negative_value");
  });
});

describe("a pause that matters", () => {
  const longest = () => analysis.silences.reduce((a, b) => (b.endMs - b.startMs > a.endMs - a.startMs ? b : a));
  const protect = (value: boolean) => ({ op: "set_gap_protected", gapId: gapId(longest()), protected: value });

  it("stays in full when protected, also at another threshold, and can be cut again", () => {
    const { startMs, endMs } = longest();
    const covers = (edl: EdlV1) => edl.keepSegments.some((keep) => keep.startMs <= startMs && keep.endMs >= endMs);
    expect(covers(base)).toBe(false);
    const edl = apply(base, [protect(true)]);
    expect(covers(edl)).toBe(true);
    expect(edl.protectedGaps).toEqual([{ id: gapId(longest()), startMs, endMs }]);
    // Only this one. The other pauses are still cut.
    expect(buildSchedule(edl.keepSegments).ranges.length).toBe(buildSchedule(base.keepSegments).ranges.length - 1);
    expect(covers(apply(edl, [{ op: "set_silence_threshold", thresholdMs: 200 }]))).toBe(true);
    expect(apply(edl, [protect(true)])).toEqual(edl);
    expect(apply(edl, [protect(false)])).toEqual(base);
    expect(apply(base, [protect(false)])).toEqual(base);
  });
});

describe("who chose what", () => {
  const [user, director] = [{ requestedBy: "user" }, { requestedBy: "director" }] as const;
  const letter = (lettering: string) => ({ op: "set_word_lettering", wordIds: decisions.script[0], lettering });
  const evenings = decisions.script[0][1]!;

  it("records the user's choices on the word, once and in one order", () => {
    const edl = apply(base, [letter("script"), retype(evenings, "Evenings."), retype(evenings, "evenings.")], user);
    expect(edl.words.find(({ id }) => id === evenings)).toMatchObject({
      text: "evenings.", lettering: "script", userSet: ["text", "lettering"],
    });
    expect(edl.words.filter(({ userSet }) => userSet)).toHaveLength(2);
    // A proposal is not a choice of the user, and neither is an unknown source.
    for (const context of [director, undefined]) {
      expect(apply(base, [letter("script")], context).words.some(({ userSet }) => userSet)).toBe(false);
    }
  });

  it("keeps a proposal from changing them, but not from agreeing or changing the rest", () => {
    const edl = apply(base, [letter("sans"), cut([ten], false)], user);
    expect(refusal(edl, [letter("script")], director)).toEqual(["user_choice", 0, decisions.script[0][0]]);
    expect(refusal(edl, [cut([ten])], director)).toEqual(["user_choice", 0, ten]);
    expect(run(edl, [letter("sans"), cut([ten], false)], director).ok).toBe(true);
    expect(run(edl, [{ op: "set_word_emphasis", wordIds: [ten], emphasis: "none" }], director).ok).toBe(true);
    // The user may always change their mind.
    expect(run(edl, [letter("script"), cut([ten])], user).ok).toBe(true);
  });

  it("keeps a proposal from cutting a word that the user kept with its segment", () => {
    const edl = apply(base, [cut([ten], false)], user);
    const { startMs } = words.find(({ id }) => id === ten)!;
    const segment = edl.keepSegments.find((keep) => keep.startMs <= startMs && keep.endMs > startMs)!;
    const operation = { op: "set_segment_deleted", segmentId: segment.id, deleted: true };
    expect(refusal(edl, [operation], director)).toEqual(["user_choice", null, ten]);
    expect(run(base, [operation], director).ok).toBe(true);
  });

  it("lets only the user say where the speaker is", () => {
    const focus = { op: "set_speaker_focus", focus: { x: 40, y: 35 } };
    expect(refusal(base, [focus], director)).toEqual(["not_allowed", 0, null]);
    const edl = apply(base, [focus], user);
    expect(edl.speakerFocus).toEqual({ x: 40, y: 35 });
    expect(apply(edl, [{ ...focus, focus: null }], user)).toEqual(base);
  });
});

describe("a proposal that is accepted in part", () => {
  const back = { ...closing, returnsTo: "op:1" };
  const director = { requestedBy: "director" } as const;

  it("gives every scene the ID it has in the whole", () => {
    const whole = apply(base, [add(chart), add(opening), add(back)], director);
    expect(whole.scenes?.map(({ id, returnsTo }) => [id, returnsTo])).toEqual([
      ["scene_r1_1", null], ["scene_r1_0", null], ["scene_r1_2", "scene_r1_1"],
    ]);
    const some = apply(base, [add(opening), add(back)], { ...director, operationIndexes: [1, 2] });
    expect(some.scenes).toEqual(whole.scenes?.filter(({ id }) => id !== "scene_r1_0"));
  });

  it("drops a link to a scene that was skipped, and names the operation of the whole at fault", () => {
    const last = apply(base, [add(back)], { ...director, operationIndexes: [2] });
    expect(last.scenes).toMatchObject([{ id: "scene_r1_2", returnsTo: null }]);
    const broken = add({ ...opening, lastWordId: opening.firstWordId });
    expect(refusal(base, [broken], { operationIndexes: [7] })).toEqual(["invalid_scene", 7, "scene_r1_7"]);
  });

  it("refuses positions that do not fit", () => {
    for (const operationIndexes of [[1], [2, 1], [1, 1], [0.5, 1]]) {
      expect(refusal(base, [add(opening), add(back)], { operationIndexes })[0]).toBe("invalid_request");
    }
  });

  it("drops the link when the earlier scene is removed later", () => {
    const edl = apply(base, [add(chart), add(opening), add(back)]);
    const without = apply(edl, [{ op: "remove_scene", id: "scene_r1_1" }]);
    expect(without.scenes?.map(({ returnsTo }) => returnsTo)).toEqual([null, null]);
  });

  it("gives the same document again for the same request", () => {
    const operations = [add(chart), add(opening), add(back)];
    expect(apply(base, operations)).toEqual(apply(base, operations));
  });

  it("draws an image that is ready", () => {
    const assetId = "6f1f0d3e-6a55-4a7f-8a69-0c1d7a5b9e11";
    const scene = { ...opening, elements: [{ kind: "asset", version: 1, assetId, treatment: "stack" }] };
    expect(statusOf(apply(base, [add(scene)], { assetIds: [assetId] })).active).toBe(true);
  });
});
