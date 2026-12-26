// What the review of a suggested edit shows, on the invoice clip.
import { describe, expect, it } from "vitest";
import { firstChoice, type Plan, type PlanContext, readPlan, sceneOf } from "@reelchemy/editorial";
import { buildSchedule, type BuiltInElement, compileInitialEdl, mapOutputFrameToSourceFrame } from "@reelchemy/edl";
import { DURATION_MS, decisions, idsOf, words } from "../../../tests/fixtures/invoices.ts";
import { goodAnswer } from "../../../tests/fixtures/plan.ts";
import {
  changedPassage,
  describeCaptions,
  describeScene,
  possibleChanges,
  toggleIdea,
  tryIdeas,
  wordsOf,
} from "../src/lib/review";

const analysis = { sourceDurationMs: DURATION_MS, silences: [{ startMs: 2_100, endMs: 2_600 }, { startMs: 12_100, endMs: 12_650 }] };
const context: PlanContext = {
  edl: compileInitialEdl(words, analysis),
  analysis,
  images: [],
  proposalId: "7e0c8f0e-8d5a-4a55-9a3b-0f3a3d9a7c11",
};
const reading = readPlan(JSON.stringify(goodAnswer()), context);
const plan: Plan = { summary: reading.summary!, groups: reading.groups, dropped: 0 };
const all = new Set(plan.groups.map(({ id }) => id));
const edited = tryIdeas(context, plan, all).edl!;
const [cut, captions, opening, paper, chart] = plan.groups as [Plan["groups"][0], ...Plan["groups"]] as Plan["groups"][0][];
const nameOf = () => "My unpaid invoices";
const linesOf = (group: Plan["groups"][0], edl = edited) =>
  Object.fromEntries(describeScene(sceneOf(group)!, edl, nameOf).map(({ label, text }) => [label, text]));

describe("choosing ideas", () => {
  it("leaves out what the AI doubts, and what depends on it", () => {
    const groups = plan.groups.map((group) =>
      group === paper ? { ...group, uncertain: true } : group === chart ? { ...group, needs: [paper!.id] } : group,
    );
    expect(firstChoice(plan.groups)).toEqual(all);
    expect(firstChoice(groups)).toEqual(new Set([...all].filter((id) => id !== paper!.id && id !== chart!.id)));
  });

  it("takes ideas that belong together at once", () => {
    const groups = plan.groups.map((group) =>
      group === paper ? { ...group, needs: [opening!.id] } : group === chart ? { ...group, needs: [paper!.id] } : group,
    );
    const linked = { ...plan, groups };
    const three = new Set([opening!.id, paper!.id, chart!.id]);
    expect(toggleIdea(linked, new Set(), chart!.id)).toEqual(three);
    expect(toggleIdea(linked, three, opening!.id)).toEqual(new Set());
    expect(toggleIdea(linked, three, chart!.id)).toEqual(new Set([opening!.id, paper!.id]));
  });

  it("names the idea that does not work with the others", () => {
    // The chart needs a figure that this cut takes away.
    const broken: Plan = {
      ...plan,
      groups: plan.groups.map((group) =>
        group === cut ? { ...group, operations: [{ op: "toggle_words_deleted", wordIds: idsOf(4), deleted: true }] } : group,
      ),
    };
    expect(tryIdeas(context, broken, all)).toMatchObject({ edl: null, faultyId: chart!.id });
    expect(tryIdeas(context, broken, new Set([...all].filter((id) => id !== cut!.id))).faultyId).toBeNull();
  });
});

it("says that a graphic was drawn by AI, and what takes its place", () => {
  const scene = sceneOf(chart!)!;
  const drawn = { ...scene, elements: [{ kind: "generated" as const, version: 1 as const, assetId: context.proposalId, wordIds: idsOf(1), timing: "v1", instead: scene.elements[0] as BuiltInElement }] };
  const [first, ...rest] = describeScene(drawn, edited, nameOf);
  expect(first).toMatchObject({ label: "Drawn by AI" });
  const usual = describeScene({ ...scene, elements: [scene.elements[0]!] }, edited, nameOf);
  expect(rest).toEqual(usual);
});

describe("listening to a cut", () => {
  it("starts before the change and ends after it, in both videos", () => {
    const { edl } = tryIdeas(context, plan, new Set([cut!.id]));
    const { before, after } = changedPassage(context.edl, edl!)!;
    const sourceAt = (keeps: typeof edited.keepSegments, frame: number) => mapOutputFrameToSourceFrame(buildSchedule(keeps), frame)!;
    // The removed words last from 4.27 s to 5.35 s.
    for (const [passage, keeps] of [[before, context.edl.keepSegments], [after, edl!.keepSegments]] as const) {
      expect(sourceAt(keeps, passage.startFrame)).toBeLessThan(4.27 * 30);
      expect(sourceAt(keeps, passage.startFrame)).toBeGreaterThan(1.5 * 30);
      expect(sourceAt(keeps, passage.endFrame)).toBeGreaterThan(5.35 * 30);
      expect(sourceAt(keeps, passage.endFrame)).toBeLessThan(8 * 30);
    }
    // The cut is what makes the second one shorter.
    const length = ({ startFrame, endFrame }: typeof before) => endFrame - startFrame;
    const saved = buildSchedule(context.edl.keepSegments).durationInFrames - buildSchedule(edl!.keepSegments).durationInFrames;
    expect(length(before) - length(after)).toBe(saved);
  });

  it("stays inside the video, and says when nothing changed", () => {
    const [first, ...rest] = context.edl.keepSegments;
    const { before, after } = changedPassage({ keepSegments: [first!, ...rest] }, { keepSegments: rest })!;
    expect([before.startFrame, after.startFrame]).toEqual([0, 0]);
    expect(after.endFrame).toBeLessThan(buildSchedule(rest).durationInFrames);
    expect(changedPassage(context.edl, context.edl)).toBeNull();
  });
});

describe("in words", () => {
  it("gives the figures of a chart with the words they come from", () => {
    expect(linesOf(chart!)).toMatchObject({
      Chart: "Bars for 40 min and 10 min, and the difference: 30 min.",
      Title: "Time per batch",
      You: "Only the graphic, with your voice.",
    });
    expect(linesOf(chart!)["Figures from"]).toMatch(/^“forty minutes.*” and “ten minutes/);
    expect(linesOf(chart!)["Appears with"]).toMatch(/“ten”/);
  });

  it("names the words on clips and of a chapter", () => {
    const scene = sceneOf(paper!)!;
    const [first, second] = wordsOf(scene, edited).map(({ id }) => id) as [string, string];
    const clip = { kind: "clip" as const, version: 1 as const, assetId: "a", treatment: "full" as const };
    const clips = describeScene({ ...scene, layout: "cover", elements: [{ ...clip, labelWordIds: [first] }, clip] }, edited, () => "a desk");
    expect(clips.filter(({ label }) => label === "Clip").map(({ text }) => text)).toEqual([expect.stringMatching(/^“a desk”, with “.+” on it$/), "“a desk”"]);
    const chapter = describeScene({ ...scene, layout: "graphic", elements: [{ kind: "chapter", version: 1, wordIds: [first, second], unit: "step" }] }, edited, () => "");
    expect(chapter[0]).toEqual({ label: "New part", text: expect.stringMatching(/^“.+”, counted as a step$/) });
  });

  it("says how a scene begins, if somebody chose it", () => {
    const scene = sceneOf(chart!)!;
    expect(describeScene(scene, edited, () => "").some(({ label }) => label === "Begins")).toBe(false);
    expect(describeScene({ ...scene, transition: "slide" }, edited, () => "")).toContainEqual({ label: "Begins", text: "Slides in from the right." });
  });

  it("says that the drawn paper is not the user's, and how the picture moves", () => {
    expect(linesOf(paper!).Picture).toContain("shows none of yours");
    expect(linesOf(opening!)).toEqual({ You: "You fill the picture.", Movement: "A slow move closer from “evenings”." });
  });

  it("shows the words that are left, and the phrases that stand out", () => {
    expect(wordsOf(sceneOf(chart!)!, edited).map(({ text }) => text).slice(0, 4)).toEqual(["it", "took", "me", "forty"]);
    const lines = Object.fromEntries(describeCaptions(captions!, edited).map(({ label, text }) => [label, text]));
    expect(lines["Stands out"]).toContain("“forty minutes”");
    expect(lines.Handwriting).toContain("“my evenings”");
    // Nothing is said about words that are cut.
    expect(edited.words.filter(({ deleted }) => deleted).map(({ id }) => id)).toEqual(decisions.remove);
  });
});

it("offers only changes that a scene can take", () => {
  const images = [{ id: "a" }, { id: "b" }];
  expect(possibleChanges(cut!, images)).toBeNull();
  expect(possibleChanges(opening!, images)).toEqual({ corner: false, speakerOnly: false, images: [] });
  expect(possibleChanges(paper!, images)).toEqual({ corner: true, speakerOnly: true, images });
  expect(possibleChanges(chart!, images)).toEqual({ corner: true, speakerOnly: true, images: [] });
});
