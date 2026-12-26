// Edits and suggestions from before the sound effects were removed
// (2026-12-26). They must open as they are and work as before. That
// they play silently is tested in packages/remotion/tests/composition.test.ts.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { editProposals, edlVersions, projects } from "../apps/web/src/db/schema.ts";
import type { EditState } from "../apps/web/src/db/versions.ts";
import { savePromptEdit } from "../apps/web/src/lib/edits.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import type { LlmProvider } from "../apps/web/src/lib/llm/types.ts";
import { acceptProposal, type ProposalView, showProposal } from "../apps/web/src/lib/proposals.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { patchOf, setText } from "../apps/web/tests/history.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { renderTools } from "../apps/web/tests/render.ts";
import { describeVideo, firstChoice, type Plan, PlanSchema, readPlan } from "../packages/editorial/src/index.ts";
import { applyPatch, compileInitialEdl, type EdlV1, EdlV1Schema } from "../packages/edl/src/index.ts";
import { operations } from "./fixtures/invoice-edit.ts";
import { DURATION_MS, idsOf, words } from "./fixtures/invoices.ts";
import { goodAnswer, standInModel } from "./fixtures/plan.ts";

const silences = [{ startMs: 2_100, endMs: 2_600 }, { startMs: 3_800, endMs: 4_250 }];
const analysis = { sourceDurationMs: DURATION_MS, silences };
const initial = compileInitialEdl(words, analysis);

/** The same value with a sound on every reveal, as the app once stored it. */
const withSounds = <T,>(value: T): T =>
  JSON.parse(JSON.stringify(value), (key, item: unknown) => (key === "sound" ? "pop" : item)) as T;
const soundsIn = (value: unknown) => JSON.stringify(value).match(/"sound":"\w+"/g)?.length ?? 0;

const made = applyPatch(initial, { summary: "x", operations }, analysis, "r", { requestedBy: "director" });
if (!made.ok) throw new Error(made.error.message);
/** With sounds on reveals and on words. */
const old: EdlV1 = {
  ...withSounds(made.edl),
  sfx: [
    { id: "sfx_1", type: "whoosh", anchorWordId: idsOf(6)[0]!, volume: 0.8 },
    { id: "sfx_2", type: "rise", anchorWordId: idsOf(0)[0]!, volume: 0.6 },
  ],
};

describe("an old edit with sounds", () => {
  it("opens as exactly itself", () => {
    expect(soundsIn(old)).toBe(4);
    expect(EdlV1Schema.parse(JSON.parse(JSON.stringify(old)))).toEqual(old);
  });

  it("does not tell the model of them", () => {
    expect(JSON.stringify(describeVideo(old, analysis, []))).not.toMatch(/sound|sfx/);
  });

  it("keeps them through edits of scenes, and a changed reveal loses its own", () => {
    const scene = old.scenes!.find(({ reveals }) => reveals.length === 3)!;
    const run = (patch: object) => {
      const result = applyPatch(old, { summary: "x", operations: [{ op: "update_scene", id: scene.id, patch }] }, analysis, "r2");
      if (!result.ok) throw new Error(result.error.message);
      return result.edl;
    };
    const other = run({ purpose: "Another reason" });
    expect([soundsIn(other), other.sfx]).toEqual([4, old.sfx]);
    expect(soundsIn(run({ reveals: scene.reveals }))).toBe(1);
  });
});

describe("in the app", async () => {
  const env = fakeEnv();
  const { client, db } = await createTestDb();
  afterAll(() => client.close());
  const tools = renderTools(env, db);
  const { edit, move, head } = tools;
  afterEach(() => vi.restoreAllMocks());

  async function oldProject(edl: EdlV1 = old) {
    const project = await tools.readyProject();
    await db.update(edlVersions).set({ edlJson: edl }).where(eq(edlVersions.id, project.first));
    await db.update(projects).set({ silencesJson: silences }).where(eq(projects.id, project.id));
    return project;
  }
  type Project = Awaited<ReturnType<typeof oldProject>>;
  const send = async <T,>(project: Project, path: string, body: object, handle: (request: Request) => Promise<Response>) => {
    const request = new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/${path}`, {
      method: "POST", headers: { origin: env.APP_ORIGIN, cookie: project.user.cookie }, body: JSON.stringify(body),
    });
    const response = await respond(() => handle(request));
    return { code: response.status, ...((await response.json()) as T) };
  };
  const chat = async (project: Project, llm: LlmProvider) =>
    send<EditState & { error?: string }>(project, "edl/prompt", { requestId: randomUUID(), expectedVersionId: await head(project.id), prompt: "Fix it" }, (request) =>
      savePromptEdit(request, project.id, { env, db, llm }));

  it("manual edits, chat edits, undo and redo work on it", async () => {
    const project = await oldProject();
    const byHand = await edit(project, patchOf(setText("Hand")));
    expect(byHand).toMatchObject({ status: 200 });
    expect([soundsIn(byHand.current.edl), byHand.current.edl.sfx]).toEqual([4, old.sfx]);
    const { llm, calls } = standInModel(patchOf(setText("Chat")));
    const byChat = await chat(project, llm);
    expect(byChat).toMatchObject({ code: 200 });
    expect(byChat.current.edl.sfx).toEqual(old.sfx);
    expect(calls[0]!.messages[0]!.content).not.toMatch(/sfx|sound/);
    await move(project, "undo");
    expect((await move(project, "undo")).current.edl).toEqual(old);
    expect((await move(project, "redo")).current.edl).toEqual(byHand.current.edl);
  });

  it("a chat answer that still adds a sound is asked for again, once", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const project = await oldProject();
    const { llm, calls } = standInModel(
      { summary: "x", operations: [{ op: "add_sfx", sfx: { type: "pop", anchorWordId: idsOf(0)[0] } }] },
      { summary: "This app has no sound effects.", operations: [] },
    );
    expect(await chat(project, llm)).toMatchObject({ code: 422, error: "no_edit", summary: "This app has no sound effects." });
    expect(calls).toHaveLength(2);
  });

  it("an open suggestion with sounds can still be read and approved, and adds none", async () => {
    const project = await oldProject(initial);
    const context = { edl: initial, analysis, images: [], proposalId: "p" };
    const { groups, footage } = readPlan(JSON.stringify(goodAnswer()), context);
    const plan: Plan = withSounds({ summary: "Old", groups, footage, dropped: 0 });
    expect(soundsIn(plan)).toBe(4);
    expect(PlanSchema.parse(plan)).toEqual(plan);
    const id = randomUUID();
    await db.insert(editProposals).values({
      id, projectId: project.id, userId: project.user.id, baseVersionId: project.first, requestId: randomUUID(),
      status: "ready", planJson: plan, deadline: new Date(), modelUsed: "m-1", promptVersion: "director-9",
    });
    const read = await respond(() =>
      showProposal(new Request(`${env.APP_ORIGIN}/x`, { headers: { cookie: project.user.cookie } }), project.id, id, { env, db }));
    expect(await read.json()).toMatchObject({ status: "ready", plan } satisfies Partial<ProposalView>);
    const groupIds = [...firstChoice(groups)];
    const approved = await send<EditState>(project, `proposals/${id}/approve`,
      { requestId: randomUUID(), expectedVersionId: project.first, expectedRevision: 1, groupIds, export: false },
      (request) => acceptProposal(request, project.id, id, { env, db, send: tools.send }));
    expect(approved.code).toBe(200);
    expect(approved.current.edl.scenes).toHaveLength(4);
    expect(soundsIn(approved.current.edl)).toBe(0);
  });
});
