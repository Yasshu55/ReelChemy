// The automatic edit from a processed video to its export, on an in-process
// Postgres with a stand-in model, library, storage and worker.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishAsset } from "../apps/web/src/db/assets.ts";
import { editRuns, projectAssets } from "../apps/web/src/db/schema.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import type { LlmProvider, LlmRequest } from "../apps/web/src/lib/llm/types.ts";
import { showProject } from "../apps/web/src/lib/project-view.ts";
import { driveRun, requestRun, retryRun, type RunContext } from "../apps/web/src/lib/run.ts";
import { STOCK_HOSTS } from "../apps/web/src/lib/stock.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { ingestTools } from "../apps/web/tests/ingest.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { failed, renderTools } from "../apps/web/tests/render.ts";
import { findStyle } from "../apps/web/src/styles/index.ts";
import { LOOK_SYSTEM, PICK_SYSTEM } from "../packages/editorial/src/index.ts";
import { assetIdsOf, compileInitialEdl } from "../packages/edl/src/index.ts";
import { STOCK_HOSTS as WORKER_HOSTS } from "../workers/media-worker/src/clip.ts";
import { DURATION_MS, idsOf, words } from "./fixtures/invoices.ts";
import { goodAnswer, usage } from "./fixtures/plan.ts";

const env = fakeEnv({ COVERR_API_KEY: "coverr-test-key" });
const { client, db } = await createTestDb();
afterAll(() => client.close());
const tools = renderTools(env, db);
/** Its jobs are the first ones of a project. */
const ingest = ingestTools(env, db);
const { newProject, newUser, row, versionsOf, sent } = tools;
type Project = Awaited<ReturnType<typeof newProject>>;

/* ------------------------------- Stand-ins -------------------------------- */

const silences = [{ startMs: 2_100, endMs: 2_600 }, { startMs: 3_800, endMs: 4_250 }];
let plan: object | Error;
let picks: (number | null)[];
let asked: LlmRequest[];
let searches: string[];
let clipOutcome: "ready" | "failed";
const llm: LlmProvider = {
  name: "stand-in", model: "m-1", canSee: true,
  async generate(request) {
    asked.push(request);
    if (request.system === LOOK_SYSTEM) {
      const marks = [{ what: "Total 40", x: 10, y: 10, width: 20, height: 5 }];
      return { text: JSON.stringify({ shows: "A pile of invoices", marks }), usage, latencyMs: 5 };
    }
    if (request.system === PICK_SYSTEM) return { text: JSON.stringify({ picks }), usage, latencyMs: 5 };
    if (plan instanceof Error) throw plan;
    return { text: JSON.stringify(plan), usage, latencyMs: 5 };
  },
};

const send: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host === "api.coverr.co") {
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer coverr-test-key");
    searches.push(url.searchParams.get("query")!);
    const hit = (n: number) => ({
      id: `clip${n}`, title: `Clip ${n}`, duration: 9, thumbnail: `https://cdn.coverr.co/${n}/thumbnail`,
      urls: { mp4_download: `https://cdn.coverr.co/${n}/1080p.mp4?download=true` },
    });
    return Response.json({ hits: [hit(1), hit(2), { ...hit(3), urls: { mp4_download: "https://evil.example/3.mp4" } }, hit(4), hit(5)] });
  }
  if (url.host === "cdn.coverr.co") return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  if (init?.method === "GET" || init?.method === undefined) return new Response(new Uint8Array([9]));
  const response = await tools.send(input, init);
  const job = tools.jobs.at(-1)!;
  if (url.origin === env.WORKER_ORIGIN && job.kind === "asset") {
    expect(job.stockUrl).toMatch(/^https:\/\/cdn\.coverr\.co\//);
    await finishAsset(db, job.jobId, 5, clipOutcome === "failed" ? { errorCode: "asset_failed" } : {
      normalizedKey: `derived/${job.projectId}/${job.jobId}/clip.mp4`, bytes: 9, width: 1920, height: 1080, durationMs: 8_000,
    });
  }
  return response;
};
const context: RunContext = { env, db, send, chooseLlm: () => llm };

const post = (project: Pick<Project, "id" | "user">, body: object = {}, origin = env.APP_ORIGIN) =>
  new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/run`, { method: "POST", headers: { origin, cookie: project.user.cookie }, body: JSON.stringify(body) });
const request = async (project: Pick<Project, "id" | "user">, body: object, origin?: string) =>
  (await respond(() => requestRun(post(project, body, origin), project.id, { env, db }))).status;
async function retry(project: Project) {
  const work: (() => Promise<void>)[] = [];
  const { status } = await respond(() => retryRun(post(project), project.id, context, (one) => void work.push(one)));
  for (const one of work) await one();
  return status;
}
const runOf = async ({ id }: { id: string }) => (await db.select().from(editRuns).where(eq(editRuns.projectId, id)))[0]!;
const viewOf = async (project: Project) => (await tools.show(project)).body;

const shots = [{ startMs: 0, endMs: DURATION_MS, faces: [{ x: 30, y: 25, width: 30, height: 20 }] }];
/** An uploaded project with a request, then its finished ingest. */
async function processed(choice: object = { mode: "full" }, { withPicture = false, picture = { width: 1_080, height: 1_920 }, storedStyle = "" } = {}) {
  const project = await newProject();
  expect(await request(project, choice)).toBe(200);
  if (storedStyle) await db.update(editRuns).set({ style: storedStyle }).where(eq(editRuns.projectId, project.id));
  const job = await ingest.startJob(project);
  const analysis = { sourceDurationMs: DURATION_MS, silences };
  expect(
    await ingest.report({
      type: "succeeded", jobId: job.jobId, latencyMs: 5, durationMs: DURATION_MS, analysis, transcriptRaw: {}, picture, shots,
      playbackKey: `derived/${project.id}/${job.jobId}/master.mp4`, audioKey: `derived/${project.id}/${job.jobId}/audio.wav`,
      transcript: { provider: job.stt.provider, model: "m", mode: "default", providerRequestId: "r", words },
    }),
  ).toMatchObject({ outcome: "recorded" });
  if (withPicture) {
    await db.insert(projectAssets).values({
      id: randomUUID(), projectId: project.id, userId: project.user.id, requestId: randomUUID(), status: "ready", description: "My invoices",
      contentType: "image/png", rawKey: "raw/x", expectedBytes: 9, normalizedKey: "derived/x.png", normalizedBytes: 9, width: 900, height: 1200,
    });
  }
  return project;
}
/** The good plan, and a scene that shows a clip while "Every single week." is said. */
const withClip = () => {
  const answer = goodAnswer();
  const [firstWordId, , lastWordId] = idsOf(1);
  const scene = {
    firstWordId, lastWordId, purpose: "Show the work", layout: "cover", framing: { move: "hold", wordId: null }, heading: null,
    elements: [{ kind: "clip", version: 1, search: "hands typing laptop", named: false }], reveals: [], returnsTo: null,
  };
  answer.groups[3] = { ...answer.groups[3]!, operations: [{ op: "add_scene", scene }] };
  return answer;
};

beforeEach(() => {
  [plan, picks, asked, searches, clipOutcome] = [goodAnswer(), [1], [], [], "ready"];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  tools.reset();
});

/* --------------------------------- Checks --------------------------------- */

it("agrees with the worker on where library files may come from", () => {
  expect(STOCK_HOSTS).toEqual(WORKER_HOSTS);
});

describe("the request", () => {
  it("belongs to the owner and can change until the video was read", async () => {
    const project = await newProject();
    expect(await request(project, { mode: "full" }, "https://evil.example")).toBe(403);
    expect(await request({ ...project, user: { ...project.user, cookie: "" } }, { mode: "full" })).toBe(401);
    expect(await request({ ...project, user: await newUser() }, { mode: "full" })).toBe(404);
    for (const body of [{}, { mode: "all" }, { mode: "full", model: "haiku" }, { mode: "full", wish: "x".repeat(501) }, { mode: "full", step: "export" }]) {
      expect(await request(project, body), JSON.stringify(body)).toBe(400);
    }
    expect(await request(project, { mode: "captions" })).toBe(200);
    expect(await request(project, { mode: "full", model: "opus", pace: "tight", wish: " Make it calm " })).toBe(200);
    expect(await runOf(project)).toMatchObject({ mode: "full", model: "opus", pace: "tight", footage: true, wish: "Make it calm", step: "waiting" });
    // Nothing happens before the video is ready.
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "waiting", attempts: 0 });
    const ready = await processed();
    expect(await request(ready, { mode: "captions" })).toBe(409);
  });

  it("sets how short the pauses get", async () => {
    const edls = await Promise.all((["gentle", "tight"] as const).map(async (pace) => {
      const project = await processed({ mode: "captions", pace });
      const [version] = await versionsOf(project.id);
      expect(version!.edlJson).toEqual(compileInitialEdl(words, { sourceDurationMs: DURATION_MS, silences }, pace, { picture: { width: 1_080, height: 1_920 }, shots, style: findStyle("paper") }));
      return version!.edlJson.keepSegments;
    }));
    expect(edls[0]).not.toEqual(edls[1]);
  });

  it("takes the format of the upload, unless the user chose one", async () => {
    const picture = { width: 3_413, height: 1_920 };
    for (const [format, size] of [["auto", [1_920, 1_080]], ["vertical", [1_080, 1_920]], ["horizontal", [1_920, 1_080]]] as const) {
      const project = await processed({ mode: "captions", format }, { picture });
      const [version] = await versionsOf(project.id);
      expect(version!.edlJson.meta).toMatchObject({ width: size[0], height: size[1], picture });
    }
    expect(await request(await newProject(), { mode: "captions", format: "square" })).toBe(400);
  });

  it("copies the chosen style into the video, and its rules go to the AI alone", async () => {
    const project = await processed({ mode: "full", style: "studio-cards" });
    const [version] = await versionsOf(project.id);
    expect(version!.edlJson.style).toEqual(findStyle("studio-cards"));
    await driveRun(context, project.id);
    const question = asked.at(-1)!.messages[0]!.content;
    expect(question).toContain("# Studio Cards");
    expect(question).toContain("Use only these layouts: speaker, split, corner, graphic, band.");
    expect(question).not.toContain("# Paper");
    expect(await request(await newProject(), { mode: "captions", style: "gone" })).toBe(400);
  });

  it("starts with Paper if the folder of the style is gone by the time the video is read", async () => {
    const [version] = await versionsOf((await processed({ mode: "captions" }, { storedStyle: "gone" })).id);
    expect(version!.edlJson.style?.id).toBe("paper");
  });
});

describe("the run", () => {
  it("edits, finds a clip and exports, all by itself", async () => {
    plan = withClip();
    const project = await processed({ mode: "full", wish: "Calm" }, { withPicture: true });
    await driveRun(context, project.id);
    const run = await runOf(project);
    expect(run).toMatchObject({ step: "rendering", note: null, errorCode: null, leaseUntil: null });

    // The picture was looked at first, and the plan was told what is in it.
    expect(asked.map(({ system }) => (system === LOOK_SYSTEM ? "look" : system === PICK_SYSTEM ? "pick" : "plan"))).toEqual(["look", "plan", "pick"]);
    expect(asked[1]!.messages[0]!.content).toContain("Total 40");
    expect(asked[1]!.messages[0]!.content).toContain("Calm");
    expect(searches).toEqual(["hands typing laptop"]);
    expect(asked[2]!.messages[0]!.content).toContain("Every single week.");
    // Four at most were asked for, and one of them is on another host.
    expect(asked[2]!.messages[0]!.images).toHaveLength(4);

    const versions = await versionsOf(project.id);
    expect(versions).toHaveLength(2);
    const edl = versions.find(({ versionNumber }) => versionNumber === 2)!.edlJson;
    const clip = edl.scenes!.flatMap(({ elements }) => elements).find(({ kind }) => kind === "clip")!;
    const [render] = sent(project);
    expect(render!.edl).toEqual(edl);
    expect(render!.assets).toMatchObject([{ assetId: assetIdsOf(clip)[0], contentType: "video/mp4", durationMs: 8_000 }]);

    const view = await viewOf(project);
    expect(view.run).toMatchObject({ step: "rendering", renderJobId: render!.jobId, leftOut: [] });
    expect(view.assets.find(({ origin }) => origin === "stock")).toMatchObject({ credit: "Videos by Coverr (coverr.co)", sourceUrl: "https://coverr.co/videos/clip1" });
    // Once more changes nothing.
    await driveRun(context, project.id);
    expect(sent(project)).toHaveLength(1);
  });

  it.each([["no still fits", [null], "ready"], ["the download fails", [1], "failed"]] as const)("shows the speaker instead if %s", async (_, answer, outcome) => {
    [plan, picks, clipOutcome] = [withClip(), [...answer], outcome];
    const project = await processed();
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null });
    const { edl } = sent(project)[0]!;
    expect(edl.scenes).toHaveLength(3);
    expect(JSON.stringify(edl.scenes)).not.toContain('"clip"');
  });

  it("keeps to captions if asked, without a model", async () => {
    const project = await processed({ mode: "captions" });
    await driveRun(context, project.id);
    expect(asked).toEqual([]);
    expect(await versionsOf(project.id)).toHaveLength(1);
    expect(sent(project)).toHaveLength(1);
  });

  it("still gives a video if there is no plan, says why, and can try again", async () => {
    plan = { summary: "Good as it is.", groups: [] };
    const project = await processed();
    await driveRun(context, project.id);
    expect((await viewOf(project)).run).toMatchObject({ step: "rendering", note: "no_ideas" });
    expect(sent(project)).toHaveLength(1);

    plan = goodAnswer();
    expect(await retry(project)).toBe(202);
    expect((await viewOf(project)).run).toMatchObject({ step: "rendering", note: null });
    expect(sent(project)).toHaveLength(2);
    expect(await versionsOf(project.id)).toHaveLength(2);

    const unset = await processed();
    await driveRun({ ...context, chooseLlm: () => null }, unset.id);
    expect((await viewOf(unset)).run).toMatchObject({ step: "rendering", note: "ai_not_configured" });
  });

  it("exports again without another plan", async () => {
    const project = await processed();
    await driveRun(context, project.id);
    await tools.tell(failed(sent(project)[0]!));
    const calls = asked.length;
    expect(await retry(project)).toBe(202);
    expect(asked).toHaveLength(calls);
    expect(sent(project)).toHaveLength(2);
    expect(await versionsOf(project.id)).toHaveLength(2);
    // A worker that is not there is a failure that can be seen.
    tools.replies.dispatch = () => new Response(null, { status: 503 });
    expect(await retry(project)).toBe(202);
    expect((await viewOf(project)).run).toMatchObject({ step: "failed", errorCode: "worker_rejected" });
  });

  it("is worked on once at a time, and goes on after a crash", async () => {
    const project = await processed();
    await Promise.all([1, 2, 3].map(() => driveRun(context, project.id)));
    expect(asked).toHaveLength(1);
    expect(sent(project)).toHaveLength(1);

    const lost = await processed();
    await db.update(editRuns).set({ step: "clips", leaseUntil: new Date(Date.now() + 60_000) }).where(eq(editRuns.projectId, lost.id));
    const goOn = vi.fn();
    const show = async () => showProject(new Request(env.APP_ORIGIN, { headers: { cookie: lost.user.cookie } }), lost.id, { env, db }, goOn);
    await show();
    expect(goOn).not.toHaveBeenCalled();
    await db.update(editRuns).set({ leaseUntil: new Date(Date.now() - 1) }).where(eq(editRuns.projectId, lost.id));
    await show();
    expect(goOn).toHaveBeenCalledWith(lost.id);
    await driveRun(context, lost.id);
    expect(await runOf(lost)).toMatchObject({ step: "rendering", note: null });
  });

  it("leaves doubtful cuts to the user", async () => {
    const answer = goodAnswer();
    answer.groups[0] = { ...answer.groups[0]!, uncertain: true };
    plan = answer;
    const project = await processed();
    await driveRun(context, project.id);
    const { run, current } = await viewOf(project);
    expect(run!.leftOut).toMatchObject([{ id: "g1", reason: answer.groups[0].reason }]);
    const [operation] = run!.leftOut[0]!.operations;
    expect(operation).toMatchObject({ op: "toggle_words_deleted", deleted: true });
    expect(current!.edl.words.find(({ id }) => id === idsOf(2)[0])).toMatchObject({ deleted: false });
    expect(await row(project.id)).toMatchObject({ status: "ready" });
  });
});
