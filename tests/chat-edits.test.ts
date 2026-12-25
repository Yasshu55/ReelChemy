// What the chat may change beyond words and captions: graphics, style, format,
// who is shown, and what the user always wants. With a stand-in model.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { edlVersions, projects } from "../apps/web/src/db/schema.ts";
import { MAX_RULES } from "../apps/web/src/db/style-rules.ts";
import type { EditState } from "../apps/web/src/db/versions.ts";
import { savePromptEdit } from "../apps/web/src/lib/edits.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import type { LlmProvider } from "../apps/web/src/lib/llm/types.ts";
import { readBase } from "../apps/web/src/lib/proposals.ts";
import { forgetRule, showRules, type StyleRuleView } from "../apps/web/src/lib/style-rules.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { patchOf, setText } from "../apps/web/tests/history.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { renderTools } from "../apps/web/tests/render.ts";
import { compileInitialEdl, sceneStatus } from "../packages/edl/src/index.ts";
import { DURATION_MS, words } from "./fixtures/invoices.ts";
import { goodAnswer, standInModel } from "./fixtures/plan.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
const tools = renderTools(env, db);
const { newUser, head, edit, move, versionsOf } = tools;
type Project = Awaited<ReturnType<typeof tools.readyProject>>;

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => {
  vi.restoreAllMocks();
  tools.reset();
});

const silences = [{ startMs: 2_100, endMs: 2_600 }, { startMs: 3_800, endMs: 4_250 }];
/** The invoice clip, filmed wide with two people in its first shot. */
async function clip() {
  const project = await tools.readyProject();
  const face = (x: number) => ({ x, y: 20, width: 12, height: 25 });
  const edlJson = compileInitialEdl(words, { sourceDurationMs: DURATION_MS, silences }, "gentle", {
    format: "vertical",
    picture: { width: 1920, height: 1080 },
    shots: [{ startMs: 0, endMs: 5_000, faces: [face(20), face(65)] }, { startMs: 5_000, endMs: DURATION_MS, faces: [face(40)] }],
  });
  await db.update(edlVersions).set({ edlJson }).where(eq(edlVersions.id, project.first));
  await db.update(projects).set({ silencesJson: silences }).where(eq(projects.id, project.id));
  return project;
}
async function ask(project: Pick<Project, "id" | "user">, llm: LlmProvider, body: object = {}) {
  const request = new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/edl/prompt`, {
    method: "POST",
    headers: { origin: env.APP_ORIGIN, cookie: project.user.cookie },
    body: JSON.stringify({ requestId: randomUUID(), expectedVersionId: await head(project.id), prompt: "Do it", ...body }),
  });
  const response = await respond(() => savePromptEdit(request, project.id, { env, db, llm }));
  return { status: response.status, ...((await response.json()) as EditState & { error?: string; summary?: string }) };
}
const answer = (...operations: object[]) => ({ summary: "Done.", operations });

const chart = goodAnswer().groups[4]!;
const ending = goodAnswer().groups[5]!;
const only = (group: object) => ({ summary: "x", groups: [group] });
const sceneOf = (group: typeof chart) => (group.operations.find((one) => (one as { op: string }).op === "add_scene") as { scene: { firstWordId: string; lastWordId: string } }).scene;
const design = (group: typeof chart, more: object = {}) => {
  const { firstWordId, lastWordId } = sceneOf(group);
  return { op: "design_scene", firstWordId, lastWordId, replaces: null, wish: "Show the saving as two bars.", ...more };
};
const kindsOf = ({ current }: EditState) => (current.edl.scenes ?? []).map(({ elements }) => elements.map(({ kind }) => kind).join("+"));

describe("graphics by chat", () => {
  it("has a new one designed, as one version that can be undone", async () => {
    const project = await clip();
    const { llm, calls } = standInModel(answer(design(chart), { op: "set_silence_threshold", thresholdMs: 500 }), only(chart));
    const saved = await ask(project, llm);
    expect(saved).toMatchObject({ status: 200, summary: "Done.", current: { versionNumber: 2 } });
    expect(kindsOf(saved)).toEqual(["comparison+takeaway"]);
    expect(saved.current.edl.silenceThresholdMs).toBe(500);
    // The designer knows what the user wants, and where.
    const question = calls[1]!.messages[0]!.content;
    expect(question).toContain("Show the saving as two bars.");
    expect(question).toContain(`from word ${sceneOf(chart).firstWordId} to word ${sceneOf(chart).lastWordId}`);
    expect((await move(project, "undo")).current.versionId).toBe(project.first);
  });

  it("replaces one, and leaves the others alone", async () => {
    const project = await clip();
    const first = await ask(project, standInModel(answer(design(chart), design(ending)), only(chart), only(ending)).llm);
    expect(kindsOf(first)).toEqual(["comparison+takeaway", ""]);
    const [old, other] = first.current.edl.scenes!;
    const calm = structuredClone(chart);
    Object.assign(sceneOf(calm), { layout: "speaker", heading: null, elements: [], reveals: [], framing: { move: "push_in", wordId: null } });
    const { llm, calls } = standInModel(answer(design(chart, { replaces: old!.id })), only(calm));
    const second = await ask(project, llm);
    expect(second.status).toBe(200);
    expect(second.current.edl.scenes).toHaveLength(2);
    expect(second.current.edl.scenes).not.toContainEqual(expect.objectContaining({ id: old!.id }));
    expect(second.current.edl.scenes).toContainEqual(other);
    // The chat sees what is there, and the designer sees what it replaces.
    expect(calls[0]!.messages[0]!.content).toContain(old!.id);
    expect(calls[1]!.messages[0]!.content).toContain("takes the place of this scene");

    const third = await ask(project, standInModel(answer({ op: "remove_scene", id: other!.id })).llm);
    expect(third.current.edl.scenes).toHaveLength(1);
  });

  it("changes nothing if the graphic cannot be made", async () => {
    const project = await clip();
    const colors = { op: "update_caption_style", patch: { textColor: "#FFFF00" } };
    const elsewhere = structuredClone(ending);
    for (const [replies, error] of [
      [[answer(colors, design(chart)), only(elsewhere), only(elsewhere)], "llm_bad_answer"],
      [[answer(colors, design(chart)), { summary: "x", groups: [] }, { summary: "x", groups: [] }], "llm_bad_answer"],
      [[answer(colors, design(chart, { firstWordId: "w_9999" }))], "unknown_word"],
      [[answer(colors, design(chart, { replaces: "scene_9" }))], "unknown_scene"],
    ] as const) {
      expect(await ask(project, standInModel(...replies).llm)).toMatchObject({ error });
      expect(await versionsOf(project.id)).toHaveLength(1);
    }
  });

  it("does not let a new one push another out", async () => {
    const project = await clip();
    await ask(project, standInModel(answer(design(chart)), only(chart)).llm);
    const again = await ask(project, standInModel(answer(design(chart)), only(chart), only(chart)).llm);
    expect(again.status).not.toBe(200);
    const { edlJson } = (await versionsOf(project.id)).find(({ versionNumber }) => versionNumber === 2)!;
    expect([...sceneStatus(edlJson)].filter(([, { active }]) => active)).toHaveLength(1);
    expect(await versionsOf(project.id)).toHaveLength(2);
  });

  it("designs at most three at a time", async () => {
    const project = await clip();
    const many = answer(...Array.from({ length: 4 }, () => design(chart)));
    expect(await ask(project, standInModel(many, many).llm)).toMatchObject({ status: 502, error: "llm_bad_answer" });
  });
});

describe("the whole video by chat", () => {
  it("changes format, style and who is shown", async () => {
    const project = await clip();
    const { llm, calls } = standInModel(answer({ op: "set_format", format: "horizontal" }, { op: "set_style", styleId: "studio-cards" }, { op: "set_view", viewIds: ["view_1"], show: 1 }));
    const { edlJson } = (await versionsOf(project.id))[0]!;
    const [view] = edlJson.views!;
    const real = answer({ op: "set_format", format: "horizontal" }, { op: "set_style", styleId: "studio-cards" }, { op: "set_view", viewIds: [view!.id], show: 1 });
    const saved = await ask(project, standInModel(real).llm);
    expect(saved.status).toBe(200);
    const { edl } = saved.current;
    expect([edl.meta.width, edl.meta.height, edl.style?.id, edl.views![0]!.show]).toEqual([1920, 1080, "studio-cards", 1]);

    await ask(project, llm);
    const shown = calls[0]!.messages[0]!.content;
    // Only the shot with two people is a choice.
    expect(shown).toContain(`"people":[["${view!.id}",2,1,"${words[0]!.id}"]]`);
    expect(shown).toContain('"id":"kinetic-noir"');
    expect(shown).toContain('"format":"horizontal"');
  });

  it("refuses a style and a person that do not exist", async () => {
    const project = await clip();
    const [version] = await versionsOf(project.id);
    const [two, one] = version!.edlJson.views!;
    for (const [operation, error] of [
      [{ op: "set_style", styleId: "gone" }, "unknown_style"],
      [{ op: "set_view", viewIds: [two!.id], show: 2 }, "unknown_view"],
      [{ op: "set_view", viewIds: [one!.id], show: 1 }, "unknown_view"],
    ] as const) expect(await ask(project, standInModel(answer(operation)).llm)).toMatchObject({ status: 422, error });
    expect(await versionsOf(project.id)).toHaveLength(1);
  });
});

describe("what a user always wants", () => {
  const rulesOf = async (user: Project["user"]) => {
    const response = await respond(() => showRules(new Request(env.APP_ORIGIN, { headers: { cookie: user.cookie } }), { env, db }));
    return ((await response.json()) as { rules: StyleRuleView[] }).rules;
  };
  const forget = async (user: Project["user"], id: string, origin = env.APP_ORIGIN) =>
    (await respond(() => forgetRule(new Request(env.APP_ORIGIN, { method: "DELETE", headers: { cookie: user.cookie, origin } }), id, { env, db }))).status;
  const remember = (rule: string) => ({ op: "remember", rule });
  const yellow = { op: "update_caption_style", patch: { highlightColor: "#FFD400", fontSize: 70 } };

  it("is kept for the style, and shapes later videos", async () => {
    const project = await clip();
    const saved = await ask(project, standInModel(answer(yellow, remember("Use yellow captions."))).llm);
    expect(saved.current.edl.captionStyle).toMatchObject({ highlightColor: "#FFD400", fontSize: 70 });
    expect(await rulesOf(project.user)).toEqual([{ id: expect.any(String) as string, styleId: "paper", rule: "Use yellow captions." }]);

    // The next plan reads it, also for other styles only their own.
    const owner = { userId: project.user.id, projectId: project.id };
    const base = async () => (await readBase({ env, db }, owner, await head(project.id), randomUUID())).guide;
    expect(await base()).toContain("- Use yellow captions.");
    await edit(project, patchOf({ op: "set_style", styleId: "kinetic-noir" }));
    expect(await base()).not.toContain("yellow captions");
    // Back in the style, its captions are the user's.
    const back = await edit(project, patchOf({ op: "set_style", styleId: "paper" }));
    expect(back.current.edl.captionStyle.highlightColor).toBe("#FFD400");

    // A stranger's videos stay as they are.
    const other = await clip();
    expect(await rulesOf(other.user)).toEqual([]);
    const plain = await edit(other, patchOf({ op: "set_style", styleId: "paper" }));
    expect(plain.current.edl.captionStyle.highlightColor).not.toBe("#FFD400");
  });

  it("can be all that was asked for, and then there is no new version", async () => {
    const project = await clip();
    const { llm } = standInModel(answer(remember("Never use icons.")));
    expect(await ask(project, llm)).toMatchObject({ status: 200, summary: "Done.", current: { versionId: project.first } });
    expect(await versionsOf(project.id)).toHaveLength(1);
    expect(await rulesOf(project.user)).toHaveLength(1);
    // Said twice, it is kept once.
    await ask(project, standInModel(answer(remember("Never use icons."))).llm);
    expect(await rulesOf(project.user)).toHaveLength(1);
  });

  it("is not kept if the edit fails", async () => {
    const project = await clip();
    await ask(project, standInModel(answer(remember("x y z"), { op: "remove_scene", id: "scene_9" })).llm);
    const { llm } = standInModel(async () => {
      await edit(project, patchOf(setText("by hand")));
      return JSON.stringify(answer(yellow, remember("Use yellow captions.")));
    });
    expect(await ask(project, llm)).toMatchObject({ status: 409, error: "stale_version" });
    expect(await rulesOf(project.user)).toEqual([]);
  });

  it("can be forgotten, by its owner only", async () => {
    const project = await clip();
    await ask(project, standInModel(answer(remember("Never use icons."))).llm);
    const [rule] = await rulesOf(project.user);
    expect(await forget(await newUser(), rule!.id)).toBe(404);
    expect(await forget(project.user, rule!.id, "https://evil.example")).toBe(403);
    expect(await forget(project.user, "1")).toBe(404);
    expect(await rulesOf(project.user)).toHaveLength(1);
    expect(await forget(project.user, rule!.id)).toBe(200);
    expect(await rulesOf(project.user)).toEqual([]);
  });

  it("has room for a few, and says so when it is full", async () => {
    const project = await clip();
    for (let i = 0; i < MAX_RULES; i += 1) await ask(project, standInModel(answer(remember(`Rule ${i}`))).llm);
    const { summary } = await ask(project, standInModel(answer(remember("One more"))).llm);
    expect(summary).toContain("full");
    expect(await rulesOf(project.user)).toHaveLength(MAX_RULES);
  });
});
