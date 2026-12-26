// What a model may say before and after the plan, and what is made of it. SPEC.md §7.8.
import { applyPatch, compileInitialEdl, type EdlV1, normalizeWords } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import {
  applyGroups, askForBetter, askToCheck, CHECK_SYSTEM, CHECK_WITH_REFERENCE_SYSTEM, chooseStills, describeCamera, describePlan, firstChoice, type Group, MAX_STILLS,
  type PlanContext, readBetter, readCriticism, readFaults, readPlan, readStory, sceneOf, storyPart, withoutWeak,
} from "../src/index.ts";

const SPEECH = "Most people waste money every month. Rent takes thirty percent of my pay. Food takes twenty percent of it. I wrote every single cost down once. That changed how I look at money today. Now I save before I spend anything. Try it for one month and tell me.";
const analysis = { sourceDurationMs: SPEECH.split(" ").length * 500, silences: [] };
const heard = normalizeWords(SPEECH.split(" ").map((text, i) => ({ text, startMs: i * 500, endMs: i * 500 + 450, confidence: 0.9, isFiller: false })), analysis.sourceDurationMs);
if (!heard.ok) throw new Error("words");
const { words } = heard;
const edl = compileInitialEdl(words, analysis);
const context: PlanContext = { edl, analysis, images: [], proposalId: "p" };
const id = (n: number) => words[n]!.id;
const scene = (from: number, to: number, wordIds: string[] = []) => ({
  kind: "scene", reason: "It helps.", uncertain: false, needs: [],
  operations: [{
    op: "add_scene",
    scene: {
      firstWordId: id(from), lastWordId: id(to), purpose: "x", layout: "speaker", framing: { move: wordIds.length ? "hold" : "push_in", wordId: wordIds.length ? null : id(to) },
      heading: null, elements: wordIds.length ? [{ kind: "giant", version: 1, wordIds }] : [], reveals: [], returnsTo: null,
    },
  }],
});
function readingOf(...groups: object[]) {
  const reading = readPlan(JSON.stringify({ summary: "x", groups }), context);
  expect(reading.problems).toEqual([]);
  return reading;
}
const edited = (groups: readonly Group[]): EdlV1 => {
  const { result } = applyGroups(context, { summary: "x", groups: [...groups] }, firstChoice(groups));
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};

describe("the storyboard", () => {
  it("keeps the moments that name words in order, and nothing else", () => {
    const beat = (from: string, to: string, more = {}) => ({ from, to, does: "claim", show: "the face", ...more });
    const story = readStory(JSON.stringify({
      about: " Money. ", promise: "p", payoff: 7,
      parts: [{ from: id(20), title: "Two" }, { from: id(0), title: "One" }, { from: "w_x", title: "None" }],
      beats: [beat(id(0), id(5), { does: "magic" }), beat(id(3), id(8)), beat("w_x", id(9)), beat(id(9), id(6)), beat(id(6), id(12), { does: "figure" }), 5],
    }), edl)!;
    expect(story).toMatchObject({ about: "Money.", payoff: "", parts: [{ title: "One" }, { title: "Two" }] });
    expect(story.beats.map(({ firstWordId, lastWordId, does }) => [firstWordId, lastWordId, does])).toEqual([[id(0), id(5), "claim"], [id(6), id(12), "figure"]]);
    // One part is no division.
    expect(readStory(JSON.stringify({ parts: [{ from: id(0), title: "One" }], beats: [beat(id(0), id(1))] }), edl)!.parts).toEqual([]);
    for (const answer of ["", "no", "[]", "{}", '{"beats": [{"from": "w_x"}]}']) expect(readStory(answer, edl), answer).toBeNull();
  });

  it("gives each part of a long video its own moments, and the story of the whole", () => {
    const story = readStory(JSON.stringify({ about: "Money", beats: [0, 6, 12].map((from) => ({ from: id(from), to: id(from + 5), does: "claim", show: `show ${from}` })) }), edl)!;
    const part = storyPart(story, { words: edl.words.slice(6, 12) });
    expect(part).toContain("Money");
    expect(part).toContain("show 6");
    expect(part).not.toContain("show 0");
    expect(part).not.toContain("show 12");
    expect(storyPart(undefined, edl)).toBe("");
  });

  it("says who is in the picture, only when that changes", () => {
    const face = (x: number) => ({ x, y: 20, width: 10, height: 20 });
    const views = [[0, [face(10), face(70)]], [4_000, [face(12), face(71)]], [9_000, [face(45)]]] as const;
    expect(describeCamera({ views: views.map(([startMs, faces]) => ({ startMs, faces: [...faces], show: "all" as const })) } as unknown as EdlV1)).toEqual([
      { second: 0, people: ["left", "right"] }, { second: 9, people: ["middle"] },
    ]);
  });
});

describe("the critic", () => {
  const first = readingOf(scene(0, 5, [id(3)]), scene(26, 33));

  it("reads the plan as what a viewer sees", () => {
    const plan = describePlan(edited(first.groups), first.groups, []);
    expect(plan.scenes.map(({ id: name, says }) => [name, says])).toEqual([["g1", "Most people waste money every month."], ["g2", expect.stringContaining("That changed")]]);
    expect(JSON.stringify(plan.scenes[0]!.shows)).toContain("money");
    // The stretch between them is shorter than twelve seconds.
    expect(plan.onlyTheSpeaker).toEqual([]);
    expect(describePlan(edl, [], []).onlyTheSpeaker).toHaveLength(1);
  });

  it("may only name scenes and quiet stretches that exist", () => {
    const answer = JSON.stringify({
      weak: [{ id: "g1", why: "Says nothing" }, { id: "g1", why: "Twice" }, { id: "g9", why: "x" }, { id: "g2" }],
      missing: [{ from: id(0), to: id(4), why: "Covered" }, { from: id(8), to: id(6), why: "Backwards" }],
    });
    expect(readCriticism(answer, edited(first.groups), first.groups)).toEqual({ weak: [{ id: "g1", why: "Says nothing", remove: false }], missing: [] });
    expect(readCriticism(JSON.stringify({ missing: [{ from: id(8), to: id(12), why: "Show it" }] }), edl, [])!.missing).toHaveLength(1);
    expect(readCriticism("fine", edl, [])).toBeNull();
  });

  it("changes what is weak, and keeps the plan if the new idea does not work", () => {
    const critique = { weak: [{ id: "g1", why: "Money is not the point", remove: false }], missing: [] };
    expect(askForBetter(critique)).toContain("groups.0: Money is not the point");
    const better = readBetter(JSON.stringify({ groups: [scene(0, 5, [id(2)])] }), context, first, critique);
    expect(better.groups.map((group) => JSON.stringify(sceneOf(group)!.elements))).toEqual([expect.stringContaining(id(2)), "[]"]);
    for (const answer of ["", '{"groups": []}', JSON.stringify({ groups: [scene(0, 5, ["w_9999"])] })]) {
      const kept = readBetter(answer, context, first, critique);
      expect(kept.groups.map((group) => JSON.stringify(sceneOf(group)!.elements)), answer).toEqual([expect.stringContaining(id(3)), "[]"]);
    }
  });

  it("takes a scene out, but never the last one", () => {
    expect(withoutWeak(context, first, ["g1"]).groups.map(({ id: name }) => name)).toEqual(["g2"]);
    expect(withoutWeak(context, first, ["g1", "g2"]).groups).toHaveLength(1);
  });
});

describe("the last look", () => {
  const reading = readingOf(scene(0, 5, [id(3)]), scene(26, 33));
  const done = edited(reading.groups);

  it("chooses the end of each scene, and the speaker in between", () => {
    const stills = chooseStills(done);
    expect(stills.map(({ firstWordId }) => firstWordId)).toEqual([id(0), null, id(26), null].slice(0, stills.length));
    expect(stills.length).toBeLessThanOrEqual(MAX_STILLS);
    expect(stills.map(({ frame }) => frame)).toEqual([...stills.map(({ frame }) => frame)].sort((a, b) => a - b));
    expect(chooseStills(done, new Set([id(26)])).map(({ firstWordId }) => firstWordId)).toEqual([id(26)]);
  });

  it("tells what should be seen, in words", () => {
    const stills = chooseStills(done);
    const question = askToCheck(stills, done, []);
    expect(question).toContain('"giant"');
    expect(question).toContain("only the speaker, with the caption");
    expect(question).not.toContain(id(3));
  });

  it("keeps the stills of a reference apart from those of the video", () => {
    const stills = chooseStills(done);
    const question = askToCheck(stills, done, [], 5);
    expect(question).toMatch(/^The first 5 pictures are from the reference and have no number\. .* still 1 is picture 6\.\nThe stills:\n/);
    expect(question.endsWith(askToCheck(stills, done, []))).toBe(true);
    // Without one, nothing has changed.
    expect(CHECK_SYSTEM).not.toMatch(/reference/);
    expect(CHECK_WITH_REFERENCE_SYSTEM.startsWith(CHECK_SYSTEM)).toBe(true);
  });

  it("takes a fault against the reference only if there is one, and only for a scene", () => {
    const stills = [{ frame: 5, firstWordId: id(0) }, { frame: 90, firstWordId: null }];
    const answer = JSON.stringify({ faults: [1, 2].map((still) => ({ still, fault: "off_reference", what: "Pale colors.", caption: null })) });
    expect(readFaults(answer, stills, 4)).toEqual([{ still: stills[0], kind: "off_reference", what: "Pale colors.", caption: null }]);
    expect(readFaults(answer, stills)).toEqual([]);
    // Another fault of the same still counts then.
    const both = JSON.stringify({ faults: [{ still: 2, fault: "off_reference", what: "x", caption: null }, { still: 2, fault: "covers_face", what: "y", caption: "up" }] });
    expect(readFaults(both, stills, 4)).toMatchObject([{ kind: "covers_face", caption: "up" }]);
  });

  it("reads one fault for each still, and moves the caption only where the speaker is alone", () => {
    const stills = [{ frame: 5, firstWordId: id(0) }, { frame: 90, firstWordId: null }];
    const fault = (still: number, more = {}) => ({ still, fault: "covers_face", what: "On the nose.", caption: "down", ...more });
    expect(readFaults(JSON.stringify({ faults: [fault(1), fault(1), fault(2), fault(3), fault(2, { fault: "ugly" })] }), stills)).toEqual([
      { still: stills[0], kind: "covers_face", what: "On the nose.", caption: null },
      { still: stills[1], kind: "covers_face", what: "On the nose.", caption: "down" },
    ]);
    expect(readFaults('{"faults": []}', stills)).toEqual([]);
    for (const answer of ["", "{}", "fine"]) expect(readFaults(answer, stills), answer).toBeNull();
  });
});

it("still applies as one patch", () => {
  expect(applyPatch(edl, { summary: "x", operations: readingOf(scene(0, 5, [id(3)])).groups[0]!.operations }, analysis, "p").ok).toBe(true);
});
