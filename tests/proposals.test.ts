// Suggested edits from the request to a saved version and its export, on an
// in-process Postgres with a stand-in model. Nothing leaves this machine.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editProposals, edlVersions, pipelineRuns, projectAssets, projects } from "../apps/web/src/db/schema.ts";
import type { EditState } from "../apps/web/src/db/versions.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import { LlmError, NO_USAGE, type LlmProvider } from "../apps/web/src/lib/llm/types.ts";
import {
  acceptProposal,
  changeProposal,
  closeProposal,
  type ProposalView,
  showProposal,
  startProposal,
} from "../apps/web/src/lib/proposals.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { patchOf, setText } from "../apps/web/tests/history.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { renderTools } from "../apps/web/tests/render.ts";
import { EDITORIAL_VERSION } from "../packages/editorial/src/index.ts";
import { compileInitialEdl, type EdlOperation } from "../packages/edl/src/index.ts";
import { decisions, DURATION_MS, idsOf, words } from "./fixtures/invoices.ts";
import { goodAnswer, layoutOf, standInModel } from "./fixtures/plan.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
const tools = renderTools(env, db);
const { newUser, head, edit, move, show, versionsOf, sent } = tools;
type Project = Awaited<ReturnType<typeof tools.readyProject>>;

const silences = [{ startMs: 2_100, endMs: 2_600 }, { startMs: 3_800, endMs: 4_250 }];
/** A project whose first version is the invoice clip. */
async function invoiceProject() {
  const project = await tools.readyProject();
  const edlJson = compileInitialEdl(words, { sourceDurationMs: DURATION_MS, silences });
  await db.update(edlVersions).set({ edlJson }).where(eq(edlVersions.id, project.first));
  await db.update(projects).set({ silencesJson: silences }).where(eq(projects.id, project.id));
  return project;
}
async function addImage({ id, user }: Project) {
  const assetId = randomUUID();
  await db.insert(projectAssets).values({
    id: assetId, projectId: id, userId: user.id, requestId: randomUUID(), status: "ready", description: "My unpaid invoices",
    contentType: "image/png", rawKey: "raw/x", expectedBytes: 9, normalizedKey: "derived/x.png", normalizedBytes: 9, width: 900, height: 1200,
  });
  return assetId;
}

interface Call {
  body?: Record<string, unknown>;
  llm?: LlmProvider | null;
  origin?: string;
  method?: string;
}
type Answer = Partial<ProposalView> & Partial<EditState> & {
  status: ProposalView["status"];
  error?: string;
  groupId?: string | null;
  export?: { id?: string; error?: string } | null;
};
async function call(project: Pick<Project, "id" | "user">, rest: string, { body = {}, llm = null, origin = env.APP_ORIGIN, method = "POST" }: Call = {}) {
  const request = new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/proposals${rest}`, {
    method,
    headers: { origin, cookie: project.user.cookie },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
  });
  const [, id = "", action] = rest.split("/");
  const context = { env, db, llm, send: tools.send };
  const response = await respond(() =>
    !id ? startProposal(request, project.id, context)
    : action === "revise" ? changeProposal(request, project.id, id, context)
    : action === "approve" ? acceptProposal(request, project.id, id, context)
    : action === "dismiss" ? closeProposal(request, project.id, id, context)
    : showProposal(request, project.id, id, context),
  );
  return { code: response.status, ...((await response.json()) as Answer) };
}
const ask = async (project: Project, llm: LlmProvider | null, body: Record<string, unknown> = {}) =>
  call(project, "", { llm, body: { requestId: randomUUID(), expectedVersionId: await head(project.id), ...body } });
const read = (project: Pick<Project, "id" | "user">, id: string) => call(project, `/${id}`, { method: "GET" });
const revise = (project: Project, id: string, body: Record<string, unknown>, llm: LlmProvider | null = null) =>
  call(project, `/${id}/revise`, { llm, body: { requestId: randomUUID(), expectedRevision: 1, ...body } });
const approve = (project: Project, id: string, groupIds: string[], body: Record<string, unknown> = {}) =>
  call(project, `/${id}/approve`, {
    body: { requestId: randomUUID(), expectedVersionId: project.first, expectedRevision: 1, groupIds, export: false, ...body },
  });

const ALL = ["g1", "g2", "g3", "g4", "g5", "g6"];
async function planned(answer: object = goodAnswer()) {
  const project = await invoiceProject();
  const made = await ask(project, standInModel(answer).llm);
  expect(made).toMatchObject({ code: 200, status: "ready", revision: 1 });
  return { project, id: made.id!, plan: made.plan! };
}
const runsOf = async ({ id }: Project) =>
  (await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id))).filter(({ stage }) => stage === "ai_plan");
const rowOf = async (id: string) => (await db.select().from(editProposals).where(eq(editProposals.id, id)))[0]!;
async function expectUntouched(project: Project) {
  expect(await versionsOf(project.id)).toHaveLength(1);
  expect(await head(project.id)).toBe(project.first);
}

beforeEach(() => void vi.spyOn(console, "warn").mockImplementation(() => undefined));
afterEach(() => {
  vi.restoreAllMocks();
  tools.reset();
});

describe("a suggestion", () => {
  it("is stored for the review and changes nothing", async () => {
    const { project, id, plan } = await planned();
    expect(plan.groups.map((group) => group.id)).toEqual(ALL);
    await expectUntouched(project);
    expect(sent(project)).toEqual([]);
    // A reload finds it.
    expect((await show(project)).body.proposal).toEqual({ id, status: "ready", revision: 1 });
    expect(await read(project, id)).toEqual({
      code: 200, id, status: "ready", revision: 1, baseVersionId: project.first, errorCode: null, plan, stale: false, silences,
    });
    expect(await runsOf(project)).toMatchObject([{
      userId: project.user.id, provider: "stand-in", model: "m-1", promptVersion: EDITORIAL_VERSION, status: "success",
      errorCode: null, step: "plan", effort: "high", runId: null, inputTokens: 9_000, uncachedInputTokens: 1_000, cacheWriteTokens: 0, cacheReadTokens: 8_000,
      outputTokens: 1_500, estimatedCostUsd: null, reportedCostUsd: "0.002000", schemaValidFirstPass: true, retryCount: 0,
    }]);
    expect(await rowOf(id)).toMatchObject({ modelUsed: "m-1", promptVersion: EDITORIAL_VERSION });
  });

  it("is noted before the model is asked, and asked for once", async () => {
    const project = await invoiceProject();
    let finish = (_text: string) => {};
    const pending = new Promise<string>((resolve) => (finish = resolve));
    const { llm, calls } = standInModel(() => pending);
    const body = { requestId: randomUUID() };
    const first = ask(project, llm, body);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const { proposal } = (await show(project)).body;
    expect(proposal).toMatchObject({ status: "planning" });
    // The same request again, and another one from a second tab.
    expect(await ask(project, llm, body)).toMatchObject({ code: 200, id: proposal!.id, status: "planning", plan: null });
    expect(await ask(project, llm)).toMatchObject({ code: 409, error: "proposal_open" });
    finish(JSON.stringify(goodAnswer()));
    expect(await first).toMatchObject({ status: "ready", id: proposal!.id });
    expect(await ask(project, llm, body)).toMatchObject({ status: "ready", id: proposal!.id });
    expect(calls).toHaveLength(1);
  });

  it("refuses bad requests, strangers, other sites and old versions before any call", async () => {
    const project = await invoiceProject();
    const { llm, calls } = standInModel();
    expect(await ask(project, null)).toMatchObject({ code: 503, error: "ai_not_configured" });
    for (const body of [{ instruction: "x".repeat(501) }, { requestId: "1" }, { plan: {} }]) {
      expect(await ask(project, llm, body)).toMatchObject({ code: 400 });
    }
    const body = { requestId: randomUUID(), expectedVersionId: project.first };
    expect(await call(project, "", { llm, body, origin: "https://evil.example" })).toMatchObject({ code: 403 });
    expect(await call({ id: project.id, user: await newUser() }, "", { llm, body })).toMatchObject({ code: 404 });
    expect(await call({ id: project.id, user: { id: randomUUID(), cookie: "" } }, "", { llm, body })).toMatchObject({ code: 401 });
    await edit(project, patchOf(setText("newer")));
    expect(await ask(project, llm, { expectedVersionId: project.first })).toMatchObject({ code: 409, error: "stale_version" });
    await db.update(projects).set({ mediaExpiresAt: new Date(Date.now() - 1_000) }).where(eq(projects.id, project.id));
    expect(await ask(project, llm)).toMatchObject({ code: 410, error: "media_expired" });
    expect(calls).toEqual([]);
    expect(await runsOf(project)).toEqual([]);
  });

  it("records a failure and its cost, and lets the user try again", async () => {
    const project = await invoiceProject();
    const usage = { ...NO_USAGE, uncachedInputTokens: 70, outputTokens: 6_000 };
    const cutOff = new LlmError("llm_truncated", 50, { usage });
    // The shorter answer is cut off as well. Both are billed.
    const failed = await ask(project, standInModel(cutOff, cutOff).llm);
    expect(failed).toMatchObject({ code: 200, status: "failed", errorCode: "llm_truncated", plan: null });
    expect((await show(project)).body.proposal).toBeNull();
    const billed = { status: "error", errorCode: "llm_truncated", inputTokens: 70, outputTokens: 6_000, estimatedCostUsd: null };
    expect(await runsOf(project)).toMatchObject([{ ...billed, retryCount: 0 }, { ...billed, retryCount: 1 }]);
    expect(await ask(project, standInModel(goodAnswer()).llm)).toMatchObject({ status: "ready" });
    await expectUntouched(project);
  });

  it("frees the project after a crash", async () => {
    const project = await invoiceProject();
    await expect(ask(project, standInModel().llm)).rejects.toThrow("unexpected call");
    expect((await show(project)).body.proposal).toBeNull();
    // The process ended without a word.
    const lost = await ask(project, standInModel(goodAnswer()).llm);
    await db.update(editProposals).set({ status: "planning", planJson: null, deadline: new Date(Date.now() - 1) }).where(eq(editProposals.id, lost.id!));
    expect(await read(project, lost.id!)).toMatchObject({ status: "failed", errorCode: "plan_deadline" });
    await db.update(editProposals).set({ status: "planning" }).where(eq(editProposals.id, lost.id!));
    expect(await ask(project, standInModel(goodAnswer()).llm)).toMatchObject({ status: "ready" });
  });

  it("limits what one user can spend", async () => {
    const project = await invoiceProject();
    const { llm, calls } = standInModel(...Array<object>(20).fill({ summary: "Good as it is.", groups: [] }));
    const results = [];
    for (let i = 0; i < 12; i += 1) results.push(await ask(project, llm));
    expect(results.filter(({ errorCode }) => errorCode === "no_ideas")).toHaveLength(10);
    expect(results.slice(10)).toMatchObject([{ code: 429 }, { code: 429 }]);
    expect(calls).toHaveLength(10);
  });

  it("can be dismissed, also while the model thinks", async () => {
    const { project, id } = await planned();
    expect(await call(project, `/${id}/dismiss`)).toMatchObject({ code: 200, status: "dismissed" });
    expect(await approve(project, id, ALL)).toMatchObject({ code: 409, error: "proposal_closed" });
    let finish = (_text: string) => {};
    const pending = new Promise<string>((resolve) => (finish = resolve));
    const { llm, calls } = standInModel(() => pending);
    const waiting = ask(project, llm);
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const open = (await show(project)).body.proposal!;
    await call(project, `/${open.id}/dismiss`);
    finish(JSON.stringify(goodAnswer()));
    expect(await waiting).toMatchObject({ id: open.id, status: "dismissed", plan: null });
    expect((await show(project)).body.proposal).toBeNull();
    await expectUntouched(project);
  });

  it("is private to its owner", async () => {
    const { project, id } = await planned();
    const stranger = { id: project.id, user: await newUser() };
    const own = await invoiceProject();
    for (const [where, rest] of [[stranger, ""], [stranger, "/dismiss"], [own, ""], [own, "/dismiss"]] as const) {
      expect(await call(where, `/${id}${rest}`, { method: rest ? "POST" : "GET" })).toMatchObject({ code: 404 });
    }
    expect(await call(project, `/${id}/dismiss`, { origin: "https://evil.example" })).toMatchObject({ code: 403 });
    expect(await read(project, "nonsense")).toMatchObject({ code: 404 });
    expect(await read(project, id)).toMatchObject({ status: "ready" });
  });
});

describe("changing one idea", () => {
  it("keeps every other idea as it is, without a model", async () => {
    const { project, id, plan } = await planned();
    const assetId = await addImage(project);
    const corner = await revise(project, id, { groupId: "g4", change: "speaker_corner" });
    expect(corner).toMatchObject({ code: 200, revision: 2 });
    expect(layoutOf(corner.plan!.groups[3])).toBe("corner");
    const swapped = await revise(project, id, { groupId: "g4", change: "swap_asset", assetId, expectedRevision: 2 });
    expect(JSON.stringify(swapped.plan!.groups[3])).toContain(assetId);
    const alone = await revise(project, id, { groupId: "g5", change: "speaker_only", expectedRevision: 3 });
    expect(layoutOf(alone.plan!.groups[4])).toBe("speaker");
    expect(alone.plan!.groups.filter(({ id }) => !["g4", "g5"].includes(id))).toEqual(plan.groups.filter(({ id }) => !["g4", "g5"].includes(id)));
    expect((await rowOf(id)).decisionsJson.changes).toEqual([
      { groupId: "g4", change: "speaker_corner" }, { groupId: "g4", change: "swap_asset" }, { groupId: "g5", change: "speaker_only" },
    ]);
    await expectUntouched(project);
  });

  it("answers a repeat with the same plan, and refuses an old revision", async () => {
    const { project, id } = await planned();
    const body = { requestId: randomUUID(), groupId: "g4", change: "speaker_corner" };
    const [a, b] = await Promise.all([revise(project, id, body), revise(project, id, { groupId: "g4", change: "speaker_only" })]);
    // One of two changes at once wins.
    expect([a.code, b.code].sort()).toEqual([200, 409]);
    const { revision } = await read(project, id);
    expect(revision).toBe(2);
    if (a.code === 200) expect(await revise(project, id, body)).toEqual(a);
    expect(await revise(project, id, { groupId: "g5", change: "speaker_only" })).toMatchObject({ code: 409, error: "stale_proposal" });
  });

  it("changes a scene that a doubtful cut would take away", async () => {
    const answer = goodAnswer();
    const operation = { op: "toggle_words_deleted" as const, wordIds: idsOf(1), deleted: true };
    answer.groups.push({ ...answer.groups[0]!, reason: "Shorter", operations: [operation] });
    const { project, id, plan } = await planned(answer);
    expect(plan).toMatchObject({ dropped: 0 });
    expect(plan.groups.filter(({ uncertain }) => uncertain)).toHaveLength(1);
    expect(await revise(project, id, { groupId: "g4", change: "speaker_corner" })).toMatchObject({ code: 200, revision: 2 });
    // Both together do not work, and the answer names the scene.
    const groupIds = plan.groups.map((group) => group.id);
    expect(await approve(project, id, groupIds, { expectedRevision: 2 })).toMatchObject({ code: 422, groupId: "g4" });
    await expectUntouched(project);
  });

  it("refuses what cannot be shown", async () => {
    const { project, id } = await planned();
    const others = await addImage(await invoiceProject());
    for (const [change, code, error] of [
      [{ groupId: "g9", change: "speaker_only" }, 404, "not_found"],
      [{ groupId: "g1", change: "speaker_only" }, 422, "change_not_possible"],
      [{ groupId: "g3", change: "speaker_corner" }, 422, "change_not_possible"],
      [{ groupId: "g4", change: "swap_asset", assetId: others }, 422, "unknown_asset"],
      [{ groupId: "g4", change: "another_idea" }, 503, "ai_not_configured"],
      [{ groupId: "g4", change: "run_code" }, 400, "invalid_request"],
      [{ groupId: "g4", change: "speaker_only", operations: [] }, 400, "invalid_request"],
    ] as const) {
      expect(await revise(project, id, change), JSON.stringify(change)).toMatchObject({ code, error });
    }
    expect(await read(project, id)).toMatchObject({ revision: 1 });
  });

  it("asks the model once for another idea, and records the cost", async () => {
    const { project, id, plan } = await planned();
    const { groups } = goodAnswer();
    const [operation] = groups[3]!.operations as [{ op: string; scene: object }];
    const other = { summary: "x", groups: [{ ...groups[3]!, reason: "Closer", operations: [{ ...operation, scene: { ...operation.scene, layout: "corner" } }] }] };
    const { llm, calls } = standInModel(other);
    const body = { requestId: randomUUID(), groupId: "g4", change: "another_idea", instruction: "Smaller me" };
    const changed = await revise(project, id, body, llm);
    expect(changed).toMatchObject({ code: 200, revision: 2 });
    expect(changed.plan!.groups[3]).toMatchObject({ id: "g4", reason: "Closer" });
    expect(changed.plan!.groups.toSpliced(3, 1)).toEqual(plan.groups.toSpliced(3, 1));
    expect(await revise(project, id, body, llm)).toEqual(changed);
    expect(calls).toHaveLength(1);
    expect(await runsOf(project)).toHaveLength(2);
    const failing = await revise(project, id, { groupId: "g4", change: "another_idea", expectedRevision: 2 }, standInModel(new LlmError("llm_timeout", 9)).llm);
    expect(failing).toMatchObject({ code: 502, error: "llm_timeout" });
    expect(await read(project, id)).toMatchObject({ revision: 2, status: "ready" });
    expect(await runsOf(project)).toHaveLength(3);
  });
});

describe("an approval", () => {
  it("makes one version from the accepted ideas, and undo takes all of it back", async () => {
    const { project, id } = await planned();
    const requestId = randomUUID();
    const saved = await approve(project, id, ALL, { requestId });
    expect(saved).toMatchObject({ code: 200, canUndo: true, canRedo: false, export: null, current: { versionNumber: 2 } });
    const { edl } = saved.current!;
    expect(edl.scenes?.map(({ layout }) => layout)).toEqual(["speaker", "split", "graphic", "speaker"]);
    expect(edl.words.filter(({ deleted }) => deleted).map((word) => word.id)).toEqual(decisions.remove);
    const [version] = (await versionsOf(project.id)).filter(({ versionNumber }) => versionNumber === 2);
    expect(version).toMatchObject({ source: "ai_director", modelUsed: "m-1", requestId, promptText: null, parentVersionId: project.first });
    expect(version!.patchJson?.summary).toBe(goodAnswer().summary);
    expect(await rowOf(id)).toMatchObject({ status: "approved", resultVersionId: version!.id, decisionsJson: { accepted: ALL } });
    expect((await show(project)).body.proposal).toBeNull();
    expect(sent(project)).toEqual([]);

    // Again with the same request, also after a later edit.
    expect(await approve(project, id, ALL, { requestId })).toEqual(saved);
    expect(await approve(project, id, ALL)).toMatchObject({ code: 409, error: "proposal_closed" });
    expect(await versionsOf(project.id)).toHaveLength(2);
    const undone = await move(project, "undo");
    expect(undone.current.versionId).toBe(project.first);
    expect((await move(project, "redo")).current.edl).toEqual(edl);
    // The director chose, not the user, so a later suggestion may change it.
    expect(edl.words.some(({ userSet }) => userSet)).toBe(false);
  });

  it("leaves skipped ideas out", async () => {
    const { project, id } = await planned();
    const saved = await approve(project, id, ["g5", "g2"]);
    const { edl } = saved.current!;
    expect(edl.scenes).toHaveLength(1);
    expect(edl.scenes![0]).toMatchObject({ id: `scene_${id}_6`, layout: "graphic" });
    expect(edl.words.filter(({ deleted }) => deleted)).toEqual([]);
    expect(await rowOf(id)).toMatchObject({ decisionsJson: { accepted: ["g2", "g5"] } });
  });

  it("exports exactly that version, once", async () => {
    const { project, id } = await planned();
    const requestId = randomUUID();
    const saved = await approve(project, id, ALL, { requestId, export: true });
    expect(saved.export).toMatchObject({ id: expect.any(String) });
    expect(await approve(project, id, ALL, { requestId, export: true })).toEqual(saved);
    const [job, ...more] = sent(project);
    expect(more).toEqual([]);
    expect(job).toMatchObject({ jobId: saved.export!.id, edl: saved.current!.edl });
    expect(await tools.renderRow(job!.jobId)).toMatchObject({ edlVersionId: saved.current!.versionId, requestId });
  });

  it("keeps the edit when the export cannot start", async () => {
    const { project, id } = await planned();
    tools.replies.dispatch = () => new Response(null, { status: 503 });
    const requestId = randomUUID();
    const saved = await approve(project, id, ALL, { requestId, export: true });
    expect(saved).toMatchObject({ code: 200, current: { versionNumber: 2 }, export: { error: expect.stringMatching(/^worker/) } });
    expect(await versionsOf(project.id)).toHaveLength(2);
  });

  it("changes nothing after the video has moved on", async () => {
    const { project, id } = await planned();
    await edit(project, patchOf(setText("newer")));
    expect(await read(project, id)).toMatchObject({ stale: true });
    const now = await head(project.id);
    for (const body of [{}, { expectedVersionId: now }]) {
      expect(await approve(project, id, ALL, body)).toMatchObject({ code: 409, error: "stale_version" });
    }
    expect(await revise(project, id, { groupId: "g4", change: "speaker_only" })).toMatchObject({ code: 409, error: "stale_version" });
    expect(await versionsOf(project.id)).toHaveLength(2);
    // Undo brings the video back to what the plan is about.
    await move(project, "undo");
    expect(await read(project, id)).toMatchObject({ stale: false });
    await move(project, "redo");
    // A new request replaces a plan that is out of date.
    expect(await ask(project, standInModel(goodAnswer()).llm)).toMatchObject({ status: "ready" });
    expect(await rowOf(id)).toMatchObject({ status: "dismissed" });
  });

  it("names the idea at fault and saves nothing", async () => {
    const { project, id } = await planned();
    const assetId = await addImage(project);
    await revise(project, id, { groupId: "g4", change: "swap_asset", assetId });
    await db.update(projectAssets).set({ hiddenAt: new Date() }).where(eq(projectAssets.id, assetId));
    expect(await approve(project, id, ALL, { expectedRevision: 2 })).toMatchObject({ code: 422, error: "unknown_asset", groupId: "g4" });
    // Another idea can still be changed, and the rest approved.
    expect(await revise(project, id, { groupId: "g5", change: "speaker_corner", expectedRevision: 2 })).toMatchObject({ code: 200 });
    await expectUntouched(project);

    const plan = (await rowOf(id)).planJson!;
    const groups = plan.groups.map((group) => (group.id === "g6" ? { ...group, needs: ["g4"] } : group));
    await db.update(editProposals).set({ planJson: { ...plan, groups } }).where(eq(editProposals.id, id));
    expect(await approve(project, id, ["g6"], { expectedRevision: 3 })).toMatchObject({ code: 422, error: "needs_group", groupId: "g6" });
    for (const [groupIds, body] of [[["g1", "g1"], {}], [[], {}], [["g77"], {}], [["g1"], { edl: {} }]] as const) {
      expect(await approve(project, id, [...groupIds], { expectedRevision: 3, ...body })).toMatchObject({ code: 400 });
    }
    expect(await approve(project, id, ["g1"])).toMatchObject({ code: 409, error: "stale_proposal" });
    await expectUntouched(project);
  });

  it("lets one of several approvals win", async () => {
    const { project, id } = await planned();
    const results = await Promise.all([approve(project, id, ALL), approve(project, id, ["g1"]), approve(project, id, ["g2"])]);
    expect(results.filter(({ code }) => code === 200)).toHaveLength(1);
    expect(results.filter(({ code }) => code === 409)).toHaveLength(2);
    expect(await versionsOf(project.id)).toHaveLength(2);
  });

  it("does not take the request of another change for its own", async () => {
    const { project, id } = await planned();
    const requestId = randomUUID();
    await edit(project, patchOf(setText("first") as EdlOperation), { requestId });
    await move(project, "undo");
    expect(await approve(project, id, ALL, { requestId })).toMatchObject({ code: 409, error: "stale_proposal" });
    expect(await rowOf(id)).toMatchObject({ status: "ready" });
  });
});
