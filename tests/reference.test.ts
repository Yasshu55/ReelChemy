// A reference video from its upload to the style in an edit (SPEC.md §6.10), on
// an in-process Postgres with a stand-in model, storage and worker.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { ingestTools, success } from "../apps/web/tests/ingest.ts";
import { renderTools } from "../apps/web/tests/render.ts";
import { listRunReports } from "../apps/web/src/db/run-reports.ts";
import { editRuns, projectAssets, userStyles } from "../apps/web/src/db/schema.ts";
import { addRule } from "../apps/web/src/db/style-rules.ts";
import { MAX_USER_STYLES } from "../apps/web/src/db/user-styles.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import type { LlmProvider, LlmRequest } from "../apps/web/src/lib/llm/types.ts";
import { LlmError } from "../apps/web/src/lib/llm/types.ts";
import { driveRun, requestRun } from "../apps/web/src/lib/run.ts";
import { readReferences } from "../apps/web/src/lib/references.ts";
import { guideFor } from "../apps/web/src/lib/style-rules.ts";
import { addReference, receiveReferenceEvent, type ReferenceTicket, removeUserStyle, showUserStyles, startReference, type UserStyleView, writeStyle } from "../apps/web/src/lib/user-styles.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { STYLE_SYSTEM } from "../packages/editorial/src/index.ts";
import { ownStyleId } from "../packages/edl/src/index.ts";
import { usage } from "./fixtures/plan.ts";
import { frames, measures, styleAnswer } from "./fixtures/reference.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
const tools = renderTools(env, db);
/** Its jobs are the first ones of a project. */
const ingest = ingestTools(env, db);
type User = Awaited<ReturnType<typeof tools.newUser>>;
type Project = Awaited<ReturnType<typeof tools.newProject>>;
const BYTES = 1_234;

let answers: (object | string | LlmError)[];
let asked: LlmRequest[];
let calls: { method: string; path: string }[];
let storage: { pictures: number; put: number; remove: number };
const llm: LlmProvider = {
  name: "stand-in", model: "m-1", effort: "high", canSee: true,
  async generate(request) {
    // The messages change with a repair.
    asked.push(structuredClone(request));
    const answer = answers.shift();
    if (answer instanceof LlmError) throw answer;
    return { text: typeof answer === "string" ? answer : JSON.stringify(answer), usage, latencyMs: 5 };
  },
};
const send: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? "GET";
  calls.push({ method, path: url.pathname });
  if (url.pathname.endsWith("/frames.json")) return Response.json({ stills: Array(storage.pictures).fill(Buffer.from("jpeg").toString("base64")) });
  if (method === "PUT") return new Response(null, { status: storage.put });
  if (method === "DELETE") return new Response(null, { status: storage.remove });
  return tools.send(input, init);
};
const context = { env, db, send, chooseLlm: () => llm as LlmProvider | null, model: "m-1" };

const request = (user: User, method: string, body?: unknown, origin = env.APP_ORIGIN) =>
  new Request(`${env.APP_ORIGIN}/api/x`, { method, headers: { origin, cookie: user.cookie }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const wish = { filename: "look.mp4", contentLength: BYTES, rightsConfirmed: true };
async function add(project: Project, changes: object = {}, { user = project.user, origin = env.APP_ORIGIN } = {}) {
  const response = await respond(() => addReference(request(user, "POST", { ...wish, ...changes }, origin), project.id, context));
  return { status: response.status, ...((await response.json()) as ReferenceTicket & { error?: string }) };
}
const start = async (user: User, id: string) => (await respond(() => startReference(request(user, "POST"), id, context))).status;
const list = async (user: User) => ((await (await respond(() => showUserStyles(request(user, "GET"), context))).json()) as { styles: UserStyleView[] }).styles;
const remove = async (user: User, id: string) => (await respond(() => removeUserStyle(request(user, "DELETE"), id, context))).status;
const rowOf = async (id: string) => (await db.select().from(userStyles).where(eq(userStyles.id, id)))[0];
const jobOf = (id: string) => tools.jobs.findLast((job) => job.kind === "reference" && job.styleId === id)! as unknown as { jobId: string; source: { url: string }; outputUrl: string; stt: object };

/** Tells the web app, and does what it would do after its answer. */
async function tell(event: Record<string, unknown> & { jobId: string }, { key = env.WORKER_CALLBACK_KEY, writes = true } = {}) {
  const path = "/api/webhooks/worker/reference";
  const body = Buffer.from(JSON.stringify(event));
  const later: (() => Promise<void>)[] = [];
  const response = await respond(() =>
    receiveReferenceEvent(
      new Request(`${env.APP_ORIGIN}${path}`, { method: "POST", headers: signedHeaders(key, { method: "POST", path, jobId: event.jobId, body }), body }),
      context, (row, reading) => void later.push(() => writeStyle(context, row, reading)),
    ),
  );
  if (writes) for (const work of later) await work();
  return { status: response.status, ...((await response.json()) as { outcome?: string; error?: string }) };
}
const read = (jobId: string, changes: object = {}) => ({ type: "succeeded", jobId, latencyMs: 9_000, measures, frames, transcription: { provider: "deepgram", model: "nova-3", ms: 700 }, ...changes });

async function started(project: Project) {
  const { referenceId } = await add(project);
  expect(await start(project.user, referenceId)).toBe(202);
  return { id: referenceId, jobId: jobOf(referenceId).jobId };
}
/** A finished private style. */
async function made(project?: Project) {
  const owner = project ?? (await tools.newProject());
  const { id, jobId } = await started(owner);
  answers = [styleAnswer()];
  expect(await tell(read(jobId))).toMatchObject({ outcome: "recorded" });
  return { project: owner, user: owner.user, id, jobId, styleId: ownStyleId(id) };
}

beforeEach(() => {
  [answers, asked, calls, storage] = [[], [], [], { pictures: frames.length, put: 200, remove: 204 }];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  tools.reset();
});

describe("the upload", () => {
  it("needs the user's word that they may use the video, and the owner of the project", async () => {
    const project = await tools.newProject();
    for (const body of [{ rightsConfirmed: false }, { rightsConfirmed: undefined }, { contentLength: 0 }, { contentLength: 524_288_001 }, { filename: "a.exe" }, { more: 1 }]) {
      expect((await add(project, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await add(project, {}, { origin: "https://evil.example" })).status).toBe(403);
    expect((await add(project, {}, { user: { id: randomUUID(), cookie: "" } })).status).toBe(401);
    expect((await add(project, {}, { user: await tools.newUser() })).status).toBe(404);
    expect(await db.select().from(userStyles).where(eq(userStyles.userId, project.user.id))).toEqual([]);

    const { status, referenceId, uploadUrl, contentType } = await add(project);
    expect([status, contentType]).toEqual([200, "video/mp4"]);
    const row = await rowOf(referenceId);
    expect(row).toMatchObject({ status: "uploading", userId: project.user.id, projectId: project.id, expectedBytes: BYTES });
    expect(Math.abs(row!.rightsConfirmedAt.getTime() - Date.now())).toBeLessThan(60_000);
    // Under the prefix that expires, with the exact size and type.
    const url = new URL(uploadUrl);
    expect(url.pathname).toBe(`/${env.R2_BUCKET}/raw/${project.user.id}/${referenceId}.mp4`);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(await list(project.user)).toEqual([]);
  });

  it("signs the same place again, for its owner only", async () => {
    const project = await tools.newProject();
    const { referenceId } = await add(project);
    expect(await add(project, { referenceId })).toMatchObject({ status: 200, referenceId });
    expect((await add(project, { referenceId, contentLength: 9 })).status).toBe(404);
    expect((await add(await tools.newProject(), { referenceId })).status).toBe(404);
  });

  it("has room for so many styles", async () => {
    const project = await tools.newProject();
    const row = { userId: project.user.id, projectId: project.id, rightsConfirmedAt: new Date(), rawKey: "raw/x", expectedBytes: 1 };
    await db.insert(userStyles).values([{ ...row, status: "failed" as const }, ...Array.from({ length: MAX_USER_STYLES }, () => ({ ...row, status: "processing" as const }))]);
    expect(await add(project)).toMatchObject({ status: 409, error: "too_many_styles" });
  });
});

describe("the job", () => {
  it("starts once, for the owner, bound to the uploaded file", async () => {
    const project = await tools.newProject();
    const { referenceId: id } = await add(project);
    expect(await start(await tools.newUser(), id)).toBe(404);
    expect(await Promise.all([start(project.user, id), start(project.user, id)])).toEqual([202, 202]);
    expect(tools.jobs.filter((job) => job.styleId === id)).toHaveLength(1);
    const { jobId, source, outputUrl, stt } = jobOf(id);
    expect(new URL(source.url).pathname).toBe(`/${env.R2_BUCKET}/raw/${project.user.id}/${id}.mp4`);
    expect(new URL(source.url).searchParams.get("X-Amz-SignedHeaders")).toBe("host;if-match");
    expect(new URL(outputUrl).pathname).toBe(`/${env.R2_BUCKET}/derived/${project.id}/${jobId}/frames.json`);
    expect(stt).toEqual({ provider: "deepgram", mode: "default" });
    expect(await list(project.user)).toMatchObject([{ id, status: "processing", stillUrl: null }]);
    // It is no file of the project.
    expect(await db.select().from(projectAssets).where(eq(projectAssets.projectId, project.id))).toEqual([]);
  });

  it("fails if the worker cannot be reached, if it says so, and if it never answers", async () => {
    const project = await tools.newProject();
    const { referenceId: id } = await add(project);
    tools.replies.dispatch = () => new Response(null, { status: 503 });
    expect(await start(project.user, id)).toBe(502);
    expect(await rowOf(id)).toMatchObject({ status: "failed", errorCode: expect.stringMatching(/^reference_worker_/) });
    tools.reset();
    const second = await started(project);
    expect(await tell({ type: "failed", jobId: second.jobId, latencyMs: 5, errorCode: "media_too_long" })).toMatchObject({ outcome: "recorded" });
    expect(await rowOf(second.id)).toMatchObject({ status: "failed", errorCode: "media_too_long" });
    const third = await started(project);
    await db.update(userStyles).set({ deadline: new Date(Date.now() - 1_000) }).where(eq(userStyles.id, third.id));
    expect((await list(project.user)).find(({ id: found }) => found === third.id)).toMatchObject({ status: "failed", errorCode: "reference_deadline" });
    // Too late.
    expect(await tell(read(third.jobId))).toMatchObject({ outcome: "duplicate" });
    expect(asked).toEqual([]);
    expect(await tools.runsOf(project.id)).toMatchObject([{ stage: "reference", status: "error" }, { stage: "reference", status: "error", errorCode: "media_too_long" }]);
  });

  it("listens only to the worker", async () => {
    const { jobId, id } = await started(await tools.newProject());
    expect((await tell(read(jobId), { key: env.WORKER_DISPATCH_KEY })).status).toBe(401);
    expect(await tell(read(randomUUID()))).toMatchObject({ status: 409, error: "stale_attempt" });
    for (const changes of [{ frames: [] }, { frames: Array(41).fill(frames[0]) }, { measures: { ...measures, shots: -1 } }]) expect((await tell(read(jobId, changes))).status).toBe(400);
    expect(await rowOf(id)).toMatchObject({ status: "processing", measuresJson: null });
  });
});

describe("the style", () => {
  it("is written by one call that sees the frames, and kept with 4 stills", async () => {
    const { project, id, jobId, styleId } = await made();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ step: "style", system: STYLE_SYSTEM });
    expect(asked[0]!.messages[0]!.images).toHaveLength(frames.length);
    const row = await rowOf(id);
    expect(row).toMatchObject({ status: "ready", name: "Night Ledger", measuresJson: measures, errorCode: null, styleJson: { id: styleId, captions: { vertical: { positionY: 63 } } } });
    expect(row!.beatsJson).toHaveLength(2);
    // Names that nobody can guess, under a prefix that does not expire.
    expect(row!.stillKeys).toHaveLength(4);
    for (const key of row!.stillKeys) expect(key).toMatch(new RegExp(`^styles/users/${project.user.id}/${id}/[0-9a-f-]{36}\\.jpg$`));
    expect(calls.filter(({ method }) => method === "PUT").map(({ path }) => path).sort()).toEqual(row!.stillKeys.map((key) => `/${env.R2_BUCKET}/${key}`).sort());
    const [view] = await list(project.user);
    expect(view).toMatchObject({ id, styleId, status: "ready", name: "Night Ledger", description: "Dark page, one green accent, quick cuts." });
    expect(view!.stillUrl).toContain("X-Amz-Signature");
    // A second report changes nothing and costs nothing.
    expect(await tell(read(jobId))).toMatchObject({ outcome: "duplicate" });
    expect(await tell({ type: "failed", jobId, latencyMs: 5, errorCode: "x" })).toMatchObject({ outcome: "duplicate" });
    expect(asked).toHaveLength(1);
    const runs = await tools.runsOf(project.id);
    expect(runs.map(({ stage, provider, step, images, latencyMs }) => ({ stage, provider, step, images, latencyMs }))).toEqual(expect.arrayContaining([
      { stage: "reference", provider: "worker", step: null, images: null, latencyMs: 9_000 },
      { stage: "reference", provider: "deepgram", step: null, images: null, latencyMs: 700 },
      { stage: "ai_plan", provider: "stand-in", step: "style", images: frames.length, latencyMs: 5 },
    ]));
    expect(runs).toHaveLength(3);
  });

  it("has one repair, without the pictures, and is refused if it stays unreadable", async () => {
    const project = await tools.newProject();
    const faint = { ...styleAnswer(), style: { ...styleAnswer().style, colors: { ...(styleAnswer().style.colors as object), ink: "#333333" } } };
    const first = await started(project);
    answers = [faint, styleAnswer()];
    await tell(read(first.jobId));
    expect(await rowOf(first.id)).toMatchObject({ status: "ready" });
    const repair = asked[1]!.messages;
    expect(repair).toHaveLength(3);
    expect(repair.some(({ images }) => images?.length)).toBe(false);
    expect(repair[2]!.content).toContain("ink on paper has a contrast of");

    const second = await started(project);
    answers = [faint, faint];
    await tell(read(second.jobId));
    expect(await rowOf(second.id)).toMatchObject({ status: "failed", errorCode: "style_unusable", styleJson: null, stillKeys: [] });
  });

  it("fails with a reason if nobody can look, or storage or the model fails", async () => {
    const project = await tools.newProject();
    const attempt = async (setUp: () => void) => {
      const { id, jobId } = await started(project);
      [answers, storage] = [[styleAnswer()], { pictures: frames.length, put: 200, remove: 204 }];
      setUp();
      expect((await tell(read(jobId))).status).toBe(200);
      const { status, errorCode } = (await rowOf(id))!;
      return [status, errorCode];
    };
    const choose = vi.spyOn(context, "chooseLlm");
    expect(await attempt(() => choose.mockReturnValueOnce(null))).toEqual(["failed", "ai_not_configured"]);
    expect(await attempt(() => choose.mockReturnValueOnce({ ...llm, canSee: false }))).toEqual(["failed", "model_cannot_see"]);
    expect(await attempt(() => (storage.pictures = 2))).toEqual(["failed", "reference_no_pictures"]);
    expect(await attempt(() => (storage.put = 500))).toEqual(["failed", "reference_failed"]);
    expect(await attempt(() => (answers = [new LlmError("llm_filtered", 5)]))).toEqual(["failed", "llm_filtered"]);
  });

  it("belongs to one user, who can delete it with everything of it", async () => {
    const { user, id, styleId } = await made();
    const stranger = await tools.newUser();
    expect(await list(stranger)).toEqual([]);
    expect(await remove(stranger, id)).toBe(404);
    const other = await tools.newProject(stranger);
    const choose = (project: Project, body: object) => respond(() => requestRun(request(project.user, "POST", { mode: "captions", ...body }), project.id, context)).then(({ status }) => status);
    expect(await choose(other, { style: styleId })).toBe(400);
    expect(await choose(other, { referenceId: id })).toBe(400);
    expect(await choose(await tools.newProject(user), { style: styleId })).toBe(200);
    // The reference of another project of the same user is not for this one.
    expect(await choose(await tools.newProject(user), { referenceId: id })).toBe(400);

    await addRule(db, { userId: user.id, styleId, rule: "Always large.", captions: null });
    const style = (await rowOf(id))!.styleJson!;
    expect(await guideFor(db, user.id, style, [])).toMatch(/^This style was read from a video that the user chose\..*\n\n# Night Ledger/);
    expect(await guideFor(db, stranger.id, style, [])).toBeUndefined();

    const keys = (await rowOf(id))!.stillKeys;
    storage.remove = 500;
    expect(await remove(user, id)).toBe(502);
    expect(await rowOf(id)).toBeDefined();
    storage.remove = 204;
    calls = [];
    expect(await remove(user, id)).toBe(200);
    expect(calls.map(({ method, path }) => `${method} ${path}`).sort()).toEqual([...keys, `raw/${user.id}/${id}.mp4`].map((key) => `DELETE /${env.R2_BUCKET}/${key}`).sort());
    expect(await list(user)).toEqual([]);
    expect(await guideFor(db, user.id, style, [])).toBeUndefined();
  });
});

describe("the stills for the check", () => {
  it("go only to an edit of their owner, and are missing rather than in the way", async () => {
    const { user, id, styleId } = await made();
    const { stillKeys } = (await rowOf(id))!;
    const seen: string[] = [];
    let answer = () => new Response(new Uint8Array([1, 2]));
    const reading = { env, db, send: (async (url) => (seen.push(new URL(String(url)).pathname), answer())) as typeof fetch };
    expect(await readReferences(reading, user.id, styleId)).toEqual(stillKeys.map(() => ({ type: "image/jpeg", base64: "AQI=" })));
    expect(seen.sort()).toEqual(stillKeys.map((key) => `/${env.R2_BUCKET}/${key}`).sort());
    seen.length = 0;
    expect(await readReferences(reading, (await tools.newUser()).id, styleId)).toEqual([]);
    expect(await readReferences(reading, user.id, undefined)).toEqual([]);
    expect(seen).toEqual([]);
    answer = () => new Response(null, { status: 404 });
    expect(await readReferences(reading, user.id, styleId)).toEqual([]);
    answer = () => {
      throw new TypeError("offline");
    };
    expect(await readReferences(reading, user.id, styleId)).toEqual([]);
  });
});

describe("an edit", () => {
  const ask = async (project: Project, body: object) => {
    const response = await respond(() => requestRun(request(project.user, "POST", { mode: "captions", ...body }), project.id, context));
    expect(response.status).toBe(200);
  };
  const heard = async (project: Project) => {
    const job = await ingest.startJob(project);
    expect(await ingest.report(success(job))).toMatchObject({ outcome: "recorded" });
  };
  const runOf = async (project: Project) => (await db.select().from(editRuns).where(eq(editRuns.projectId, project.id)))[0]!;
  const heads = async (project: Project) => (await tools.versionsOf(project.id)).toSorted((a, b) => a.versionNumber - b.versionNumber).map(({ edlJson }) => edlJson.style?.id);

  it("starts in a private style, and an old one can be used in a new video", async () => {
    const { user, styleId } = await made();
    const project = await tools.newProject(user);
    await ask(project, { style: styleId });
    await heard(project);
    expect(await heads(project)).toEqual([styleId]);
  });

  it("waits for the style of its reference, and never draws the reference", async () => {
    const project = await tools.newProject();
    const { id, jobId } = await started(project);
    await ask(project, { style: "studio-cards", referenceId: id });
    await heard(project);
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const driving = driveRun(context, project.id);
    await vi.waitFor(async () => expect((await runOf(project)).step).toBe("style"));
    answers = [styleAnswer()];
    await tell(read(jobId));
    await vi.advanceTimersByTimeAsync(3_100);
    vi.useRealTimers();
    await driving;
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null });
    expect(await heads(project)).toEqual(["studio-cards", ownStyleId(id)]);
    const [render] = tools.sent(project);
    expect(render!.edl.style?.name).toBe("Night Ledger");
    // Neither the video nor its stills go to the export.
    expect(render!.assets).toEqual([]);
    expect(JSON.stringify(render)).not.toContain(`/${id}`);
    expect(JSON.stringify(render)).not.toContain("styles/users");
    const [report] = await listRunReports(db, { owner: { userId: project.user.id }, limit: 1 });
    expect(report).toMatchObject({ stages: { style: { calls: 1, images: frames.length } }, worker: { reference: 9_000 } });
  });

  it("goes on in the chosen style if the reference fails", async () => {
    for (const fails of ["never sent", "failed"]) {
      const project = await tools.newProject();
      const { referenceId } = await add(project);
      if (fails === "failed") {
        expect(await start(project.user, referenceId)).toBe(202);
        await tell({ type: "failed", jobId: jobOf(referenceId).jobId, latencyMs: 5, errorCode: "media_unsupported" });
      }
      await ask(project, { style: "studio-cards", referenceId });
      await heard(project);
      await driveRun(context, project.id);
      expect(await runOf(project), fails).toMatchObject({ step: "rendering", note: "reference_failed" });
      expect(await heads(project)).toEqual(["studio-cards"]);
    }
  });
});
