// The automatic edit from a processed video to its export, on an in-process
// Postgres with a stand-in model, library, storage and worker.
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishAsset } from "../apps/web/src/db/assets.ts";
import { listRunReports } from "../apps/web/src/db/run-reports.ts";
import { editRuns, edlVersions, pipelineRuns, projectAssets, stockSearches } from "../apps/web/src/db/schema.ts";
import { graphicKeys } from "../apps/web/src/lib/graphics.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import type { LlmProvider, LlmRequest } from "../apps/web/src/lib/llm/types.ts";
import { showProject } from "../apps/web/src/lib/project-view.ts";
import { driveRun, requestRun, retryRun, type RunContext } from "../apps/web/src/lib/run.ts";
import { LEASE_RENEWAL_MS } from "../apps/web/src/db/runs.ts";
import { STOCK_HOSTS } from "../apps/web/src/lib/stock.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { ingestTools } from "../apps/web/tests/ingest.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { failed, renderTools } from "../apps/web/tests/render.ts";
import { findStyle } from "../apps/web/src/styles/index.ts";
import { CHECK_SYSTEM, CHECK_WITH_REFERENCE_SYSTEM, CRITIC_SYSTEM, GRAPHIC_LOOK_SYSTEM, GRAPHIC_SYSTEM, LOOK_SYSTEM, PICK_SYSTEM, STORY_SYSTEM, SYSTEM } from "../packages/editorial/src/index.ts";
import { assetIdsOf, compileInitialEdl, drawnEdit, EdlV1Schema } from "../packages/edl/src/index.ts";
import { STOCK_HOSTS as WORKER_HOSTS } from "../workers/media-worker/src/clip.ts";
import { commonsVideo } from "./fixtures/commons.ts";
import { graphicKeys as workerKeys } from "../workers/media-worker/src/graphic/job.ts";
import { DURATION_MS, idsOf, words } from "./fixtures/invoices.ts";
import { goodAnswer, usage } from "./fixtures/plan.ts";

const env = fakeEnv({ WIKIMEDIA_CONTACT: "https://app.example/contact" });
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
/** The answer to a question for another idea. */
let another: object;
let picks: (number | null)[];
let asked: LlmRequest[];
let searches: string[];
let clipOutcome: "ready" | "failed";
let wikimedia: "up" | "down";
/** One answer for each look at the finished edit, for the still of a scene. */
let looks: ((question: string) => object)[];
let stillsOutcome: "drawn" | "refused" | "broken";
/** What the model writes for a graphic, what the worker says about the stills of it, and what somebody sees in them. */
let drawings: string[];
let drawn: object[];
let seen: string[][];
let filmOutcome: "ready" | "failed";
const code = (name: string) => JSON.stringify({ code: `export default function ${name}() { return null; }` });
let framesOutcome: typeof stillsOutcome;
/** What storage holds of references, by the end of the key. */
let references: Record<string, () => Response>;
const NAMES = new Map([[GRAPHIC_SYSTEM, "graphic"], [GRAPHIC_LOOK_SYSTEM, "graphic_look"], [LOOK_SYSTEM, "look"], [STORY_SYSTEM, "story"], [CRITIC_SYSTEM, "critic"], [PICK_SYSTEM, "pick"], [CHECK_SYSTEM, "check"], [CHECK_WITH_REFERENCE_SYSTEM, "check"]]);
const kindOf = ({ system }: LlmRequest) => NAMES.get(system) ?? "plan";
const kinds = () => asked.map(kindOf);
const plans = () => asked.filter((one) => kindOf(one) === "plan");
const story = () => ({ about: "Invoices take too long", promise: "p", payoff: "q", parts: [], beats: [{ from: words[0]!.id, to: words.at(-1)!.id, does: "claim", show: "the pile" }] });
const llm: LlmProvider = {
  name: "stand-in", model: "m-1", effort: "high", canSee: true,
  async generate(request) {
    asked.push(request);
    if (request.system === LOOK_SYSTEM) {
      const marks = [{ what: "Total 40", x: 10, y: 10, width: 20, height: 5 }];
      return { text: JSON.stringify({ shows: "A pile of invoices", marks }), usage, latencyMs: 5 };
    }
    if (request.system === GRAPHIC_SYSTEM) return { text: drawings.shift() ?? code("Drawing"), usage, latencyMs: 5 };
    if (request.system === GRAPHIC_LOOK_SYSTEM) return { text: JSON.stringify({ problems: seen.shift() ?? [] }), usage, latencyMs: 5 };
    if (request.system === PICK_SYSTEM) return { text: JSON.stringify({ picks }), usage, latencyMs: 5 };
    if (request.system === STORY_SYSTEM) return { text: JSON.stringify(story()), usage, latencyMs: 5 };
    if (request.system === CRITIC_SYSTEM) return { text: JSON.stringify({ weak: [], missing: [] }), usage, latencyMs: 5 };
    if (kindOf(request) === "check") return { text: JSON.stringify(looks.shift()?.(request.messages[0]!.content) ?? { faults: [] }), usage, latencyMs: 5 };
    if (request.messages[0]!.content.includes("Somebody looked at the finished video")) return { text: JSON.stringify(another), usage, latencyMs: 5 };
    if (plan instanceof Error) throw plan;
    return { text: JSON.stringify(plan), usage, latencyMs: 5 };
  },
};

const send: typeof fetch = async (input, init) => {
  const url = new URL(String(input));
  if (url.host === "commons.wikimedia.org") {
    // Without a time to come back, this ends the search at once.
    if (wikimedia === "down") return new Response(null, { status: 429, headers: { "retry-after": "86400" } });
    searches.push(url.searchParams.get("gsrsearch")!);
    const pages = [1, 2, 3, 4, 5].map((n) => ({ index: n, ...commonsVideo({ name: `clip${n}.webm`, ...(n === 3 ? { thumb: "https://evil.example/3.jpg" } : {}) }) }));
    return Response.json({ batchcomplete: true, query: { pages } });
  }
  if (url.host === "upload.wikimedia.org") return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
  if (url.pathname.endsWith("/frames.json")) {
    const job = tools.jobs.findLast(({ kind }) => kind === "frames") as unknown as { frames: number[] };
    return framesOutcome === "broken" ? new Response("{}") : Response.json({ stills: job.frames.map(() => "BBBB") });
  }
  if (url.pathname === "/jobs/frames" && framesOutcome === "refused") return new Response(null, { status: 404 });
  if (url.pathname.includes("/styles/")) {
    const key = Object.keys(references).find((end) => url.pathname.endsWith(end));
    return key ? references[key]!() : new Response(null, { status: 404 });
  }
  if (url.pathname.endsWith("/stills.json")) {
    const job = tools.jobs.findLast(({ kind }) => kind === "stills") as unknown as { frames: number[] };
    return stillsOutcome === "broken" ? new Response("{}") : Response.json({ stills: job.frames.map(() => "AAAA") });
  }
  if (url.pathname.endsWith("/graphic.json")) {
    const job = tools.jobs.find(({ jobId }) => url.pathname.includes(jobId)) as unknown as GraphicJob;
    if (!job.filmUrl) return Response.json(drawn.shift() ?? { ok: true, drawMs: 40, stills: ["AAAA", "AAAA", "AAAA"], film: null });
    if (filmOutcome === "failed") return Response.json({ ok: false, drawMs: 60, code: "timeout", problems: ["too long"] });
    const { width, height, durationInFrames } = job.graphic;
    return Response.json({ ok: true, drawMs: 60, stills: [], film: { bytes: 900, width, height, durationMs: Math.round(((durationInFrames + 12) * 1_000) / 30) } });
  }
  if (url.pathname === "/jobs/stills" && stillsOutcome === "refused") return new Response(null, { status: 503 });
  if (init?.method === "GET" || init?.method === undefined) return new Response(new Uint8Array([9]));
  const response = await tools.send(input, init);
  const job = tools.jobs.at(-1)!;
  if (url.origin === env.WORKER_ORIGIN && job.kind === "asset") {
    expect(job.stockUrl).toMatch(/^https:\/\/upload\.wikimedia\.org\//);
    await finishAsset(db, job.jobId, 5, clipOutcome === "failed" ? { errorCode: "asset_failed" } : {
      normalizedKey: `derived/${job.projectId}/${job.jobId}/clip.mp4`, bytes: 9, width: 1920, height: 1080, durationMs: 4_000,
    });
  }
  return response;
};
interface GraphicJob {
  kind: string;
  jobId: string;
  source: string;
  filmUrl: string | null;
  graphic: { width: number; height: number; durationInFrames: number; words: { text: string; startFrame: number }[] };
}
const graphicJobs = ({ id }: { id: string }) => tools.jobs.filter(({ kind, projectId }) => kind === "graphic" && projectId === id) as unknown as GraphicJob[];
const context: RunContext = { env, db, send, chooseLlm: () => llm };
/** The models that a request may name. */
const models = ["sonnet", "opus"].map((id) => ({ id, name: id, provider: "anthropic" as const, model: id, reasoning: "high" as const }));

const post = (project: Pick<Project, "id" | "user">, body: object = {}, origin = env.APP_ORIGIN) =>
  new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/run`, { method: "POST", headers: { origin, cookie: project.user.cookie }, body: JSON.stringify(body) });
const request = async (project: Pick<Project, "id" | "user">, body: object, origin?: string) =>
  (await respond(() => requestRun(post(project, body, origin), project.id, { env: { ...env, LLM_MODELS: models }, db }))).status;
async function retry(project: Project) {
  const work: (() => Promise<void>)[] = [];
  const { status } = await respond(() => retryRun(post(project), project.id, context, (one) => void work.push(one)));
  for (const one of work) await one();
  return status;
}
const runOf = async ({ id }: { id: string }) => (await db.select().from(editRuns).where(eq(editRuns.projectId, id)))[0]!;
const sentClip = ({ id }: Pick<Project, "id">) => tools.jobs.find((job) => job.kind === "asset" && job.projectId === id);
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

/** The good plan, and one graphic drawn for "Every single week.", with steps that can stand in for it. */
const withGraphic = () => {
  const answer = goodAnswer();
  const wordIds = idsOf(1);
  const scene = {
    firstWordId: wordIds[0], lastWordId: wordIds.at(-1), purpose: "Show the work", layout: "split", framing: { move: "hold", wordId: null }, heading: null,
    elements: [{ kind: "generated", version: 1, shows: "A calendar whose days fill up with paper.", wordIds, instead: { kind: "steps", version: 1, form: "loop", rows: [{ wordIds: [wordIds[0]] }, { wordIds: [wordIds[2]] }] } }],
    reveals: [], returnsTo: null,
  };
  answer.groups[3] = { ...answer.groups[3]!, operations: [{ op: "add_scene", scene }] };
  return answer;
};

beforeEach(() => {
  [drawings, drawn, seen, filmOutcome] = [[], [], [], "ready"];
  [plan, picks, asked, searches, clipOutcome, wikimedia] = [goodAnswer(), [1], [], [], "ready", "up"];
  [another, looks, stillsOutcome, framesOutcome, references] = [{}, [], "drawn", "drawn", {}];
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
    for (const body of [{}, { mode: "all" }, { mode: "full", model: "haiku" }, { mode: "full", wish: "x".repeat(501) }, { mode: "full", step: "export" }, { mode: "full", tag: "x".repeat(41) }, { mode: "full", tag: "a\u001b[2Jb" }]) {
      expect(await request(project, body), JSON.stringify(body)).toBe(400);
    }
    expect(await request(project, { mode: "captions" })).toBe(200);
    // Without a choice it is the first model.
    expect(await runOf(project)).toMatchObject({ model: "sonnet" });
    expect(await request(project, { mode: "full", model: "opus", pace: "tight", wish: " Make it calm ", tag: " Invoices " })).toBe(200);
    expect(await runOf(project)).toMatchObject({ mode: "full", model: "opus", pace: "tight", footage: true, wish: "Make it calm", tag: "Invoices", step: "waiting" });
    // Nothing happens before the video is ready.
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "waiting", attempts: 0 });
    const ready = await processed();
    expect(await request(ready, { mode: "captions" })).toBe(409);
  });

  it("starts without any model set up, and then takes no choice", async () => {
    const project = await newProject();
    const ask = async (body: object) => (await respond(() => requestRun(post(project, body), project.id, { env, db }))).status;
    expect(await ask({ mode: "full", model: "opus" })).toBe(400);
    expect(await ask({ mode: "full" })).toBe(200);
    expect(await runOf(project)).toMatchObject({ mode: "full", model: "none" });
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
    const { style, messages } = plans().at(-1)!;
    expect(style).toContain("# Studio Cards");
    expect(style).toContain("Use only these layouts: speaker, split, corner, graphic, band.");
    expect(style).not.toContain("# Paper");
    expect(messages[0]!.content).not.toContain("# Studio Cards");
    // The same text for the storyboard, the plan, the critic and the check.
    const styled = asked.filter((one) => ["story", "plan", "critic", "check"].includes(kindOf(one)));
    expect(new Set(styled.map(kindOf)).size).toBe(4);
    expect(new Set(styled.map((one) => one.style))).toEqual(new Set([style]));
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
    expect(kinds()).toEqual(["look", "story", "plan", "critic", "pick", "check"]);
    expect(run.checks).toMatchObject({ skipped: null, found: 0, fixed: 0 });
    expect(asked[2]!.messages[0]!.content).toContain("Invoices take too long");
    expect(asked[2]!.messages[0]!.content).toContain("Total 40");
    expect(asked[2]!.messages[0]!.content).toContain("Calm");
    expect(searches).toEqual(["hands typing laptop filetype:video"]);
    expect(asked[4]!.messages[0]!.content).toContain("Every single week.");
    // Four at most were asked for, and one of them is on another host.
    expect(asked[4]!.messages[0]!.images).toHaveLength(4);
    expect(sentClip(project)).toMatchObject({ contentType: "video/mp4", stockUrl: "https://upload.wikimedia.org/wikipedia/commons/clip1.webm", userAgent: "ReelChemy/1.0 (https://app.example/contact)" });

    const versions = await versionsOf(project.id);
    expect(versions).toHaveLength(2);
    const edl = versions.find(({ versionNumber }) => versionNumber === 2)!.edlJson;
    const clip = edl.scenes!.flatMap(({ elements }) => elements).find(({ kind }) => kind === "clip")!;
    const [render] = sent(project);
    expect(render!.edl).toEqual(edl);
    expect(render!.assets).toMatchObject([{ assetId: assetIdsOf(clip)[0], contentType: "video/mp4", durationMs: 4_000, credit: "Ann Lee, CC BY 4.0, via Wikimedia Commons" }]);

    const view = await viewOf(project);
    expect(view.run).toMatchObject({ step: "rendering", renderJobId: render!.jobId, leftOut: [] });
    // The user sees what there was to choose from.
    expect(view.run!.checks!.clips).toMatchObject([{ search: "hands typing laptop", outcome: "chosen", options: [{ title: "clip1.webm", state: "chosen", isVideo: true }, { state: "rejected" }, { state: "rejected" }, { state: "rejected" }] }]);
    expect(view.assets.find(({ origin }) => origin === "stock")).toMatchObject({ credit: "Ann Lee, CC BY 4.0, via Wikimedia Commons", sourceUrl: "https://commons.wikimedia.org/wiki/File:clip1.webm" });
    // Once more changes nothing.
    await driveRun(context, project.id);
    expect(sent(project)).toHaveLength(1);
  });

  it("records every call and the stills, for the report of its owner only", async () => {
    plan = withClip();
    const named = { ...context, chooseLlm: (model: string) => ({ ...llm, model: `claude-${model}-5-6` }) };
    const first = await processed({ mode: "full", model: "sonnet", tag: "same clip" }, { withPicture: true });
    const second = await processed({ mode: "full", model: "opus", tag: "same clip" });
    for (const { id } of [first, second]) await driveRun(named, id);

    const { id: runId } = await runOf(first);
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, first.id));
    const calls = rows.filter(({ stage }) => stage === "ai_plan");
    expect(calls.map(({ step }) => step)).toEqual(["picture", "storyboard", "plan", "critic", "clips", "check"]);
    // 1,000 tokens at $2, 8,000 at $0.10 and 1,500 at $10 for a million.
    for (const call of calls) expect(call).toMatchObject({ runId, effort: "high", status: "success", estimatedCostUsd: "0.017800", reportedCostUsd: "0.002000" });
    expect(calls[0]!.images).toBe(1);
    expect(calls[4]!.images).toBe(4);
    // One still of the only shot, for the storyboard and for the plan, but not for the critic.
    expect(calls.slice(1, 4).map(({ images }) => images)).toEqual([1, 1, 0]);
    expect(rows.filter(({ stage }) => stage === "keyframes")).toMatchObject([{ runId, provider: "worker", status: "success", step: null }]);
    expect(rows.filter(({ stage }) => stage === "stills")).toMatchObject([{ runId, provider: "worker", status: "success", step: null }]);

    const reports = await listRunReports(db, { owner: { userId: first.user.id } });
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({
      projectId: first.id, tag: "same clip", model: "claude-sonnet-5-6", efforts: "high", style: "paper", format: "vertical", state: "exported",
      sourceMs: DURATION_MS, clips: 1, graphics: 0, faultsFound: 0, faultsFixed: 0, worker: { ingest: 5, transcription: null, export: null },
      total: { calls: 6, failed: 0, cost: { known: expect.closeTo(6 * 0.0178, 6), missing: 0 }, reportedCost: null },
    });
    expect(reports[0]!.scenes).toBeGreaterThan(0);
    expect(reports[0]!.finalMs).toBeLessThan(DURATION_MS);
    expect(await listRunReports(db, { owner: { userId: (await newUser()).id } })).toEqual([]);
    // The owner's script sees both, and more was paid for the second model.
    const both = await listRunReports(db, { owner: "everyone", tag: "same clip" });
    expect(both.map(({ projectId }) => projectId).sort()).toEqual([first.id, second.id].sort());
    expect(both.find(({ projectId }) => projectId === second.id)!.stages.plan!.cost.known).toBeCloseTo(0.0356, 6);
  });

  it("shows the raw footage before the storyboard and the plan, and nothing that could be copied as a time", async () => {
    const project = await processed();
    await driveRun(context, project.id);
    const job = tools.jobs.find(({ kind, projectId }) => kind === "frames" && projectId === project.id) as unknown as Record<string, unknown>;
    expect(job).toMatchObject({ projectId: project.id, size: 512, frames: [expect.any(Number)] });
    expect(job).not.toHaveProperty("edl");
    const about = `[{"picture":1,"shot":1,"from":"${words[0]!.id}","to":"${words.at(-1)!.id}"}]`;
    for (const kind of ["story", "plan"]) {
      const { messages, system, style } = asked.find((one) => kindOf(one) === kind)!;
      expect(messages[0]!.images).toEqual([{ type: "image/jpeg", base64: "BBBB" }]);
      expect(messages[0]!.content).toContain(about);
      // The cached blocks are the same with and without them.
      expect(system + style).not.toContain('"picture":1');
    }
  });

  it.each(["refused", "broken"] as const)("plans without the raw footage if its stills are %s, and says so in the records", async (outcome) => {
    framesOutcome = outcome;
    const project = await processed();
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null });
    for (const { messages } of asked.filter((one) => kindOf(one) !== "check")) expect(messages[0]).not.toHaveProperty("images");
    expect(JSON.stringify(asked)).not.toContain("stills of the raw footage, before any edit");
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ stage }) => stage === "keyframes")).toMatchObject([{ status: "error", errorCode: "no_keyframes" }]);
  });

  it("makes no stills of the raw footage for a model that cannot see", async () => {
    const project = await processed();
    await driveRun({ ...context, chooseLlm: () => ({ ...llm, canSee: false }) }, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering" });
    expect(tools.jobs.filter(({ kind, projectId }) => kind === "frames" && projectId === project.id)).toEqual([]);
    expect(asked.some(({ messages }) => messages.some(({ images }) => images?.length))).toBe(false);
  });

  it("records the stills that did not come as a failure", async () => {
    stillsOutcome = "refused";
    const project = await processed();
    await driveRun(context, project.id);
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ stage }) => stage === "stills")).toMatchObject([{ status: "error", errorCode: "no_stills" }]);
  });

  it("asks Wikimedia once a day for the same words", async () => {
    await db.delete(stockSearches);
    plan = withClip();
    for (const [age, asks] of [[0, 1], [0, 1], [25, 2]] as const) {
      // The rows get older. An expired one is written over.
      await db.update(stockSearches).set({ expiresAt: new Date(Date.now() + (24 - age) * 3_600_000) });
      const project = await processed();
      await driveRun(context, project.id);
      expect(searches).toHaveLength(asks);
      expect(sent(project)[0]!.assets).toHaveLength(1);
    }
    const [row, ...others] = await db.select().from(stockSearches);
    expect(others).toEqual([]);
    expect(row!.key).toMatch(/^[0-9a-f]{64}$/);
    expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
    expect(JSON.stringify(row)).not.toContain("hands typing");
  });

  it("keeps no failure of Wikimedia, and finishes without the clip", async () => {
    await db.delete(stockSearches);
    [plan, wikimedia] = [withClip(), "down"];
    const project = await processed();
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null });
    expect(JSON.stringify(sent(project)[0]!.edl.scenes)).not.toContain('"clip"');
    expect(await db.select().from(stockSearches)).toEqual([]);
  });

  it("asks nobody without a contact, and says so to the plan", async () => {
    plan = withClip();
    const project = await processed();
    await driveRun({ ...context, env: { ...env, WIKIMEDIA_CONTACT: undefined } }, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering" });
    expect(searches).toEqual([]);
    expect(plans()[0]!.messages[0]!.content).toContain("No library can be searched for this video");
    expect(sentClip(project)).toBeUndefined();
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

  it("keeps the music of the user, and never shows it to a model", async () => {
    const project = await processed();
    const [assetId, contentType] = [randomUUID(), "audio/mpeg" as const];
    await db.insert(projectAssets).values({
      id: assetId, projectId: project.id, userId: project.user.id, requestId: randomUUID(), status: "ready", description: "My secret song", rightsConfirmedAt: new Date(),
      contentType, rawKey: "raw/x", expectedBytes: 9, normalizedKey: "derived/x/music.m4a", normalizedBytes: 9, durationMs: 9_000,
    });
    const [first] = await versionsOf(project.id);
    const music = { assetId, volume: 0.6, duck: 0.7 };
    await db.update(edlVersions).set({ edlJson: { ...first!.edlJson, music } }).where(eq(edlVersions.projectId, project.id));
    await driveRun(context, project.id);
    // The transitions are in the first cached block, which is the same in every call.
    const systems = new Set(plans().map(({ system }) => system));
    expect([...systems]).toEqual([SYSTEM]);
    expect(SYSTEM).toContain("  - slide: ");
    // Nobody looks at a song, and stills are silent.
    expect(kinds()).toEqual(["story", "plan", "critic", "check"]);
    expect(JSON.stringify(asked)).not.toMatch(/secret song|"image_1"/);
    const stills = tools.jobs.find(({ kind }) => kind === "stills") as unknown as { edl: object; assets: object[] };
    expect(stills.assets).toEqual([]);
    expect(stills.edl).not.toHaveProperty("music");
    const [render] = sent(project);
    expect(render!.edl).toMatchObject({ music });
    expect(render!.assets).toEqual([{ assetId, contentType: "audio/mp4", bytes: 9, url: expect.stringContaining("/music.m4a?") }]);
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
    expect(plans()).toHaveLength(1);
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

  it("keeps its lease as long as it works, however long a step takes", async () => {
    const project = await processed();
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"], now: Date.now() });
    try {
      let finish = () => {};
      const slow = new Promise<void>((resolve) => void (finish = resolve));
      const working = driveRun({ ...context, chooseLlm: () => ({ ...llm, generate: async (question) => (await slow, llm.generate(question)) }) }, project.id);
      await vi.waitFor(async () => expect((await runOf(project)).leaseUntil).not.toBeNull());
      const first = (await runOf(project)).leaseUntil!.getTime();
      // Longer than the lease was at first.
      for (let minute = 0; minute < 20; minute += 1) {
        await vi.advanceTimersByTimeAsync(LEASE_RENEWAL_MS);
        await vi.waitFor(async () => expect((await runOf(project)).leaseUntil!.getTime()).toBeGreaterThan(Date.now() + LEASE_RENEWAL_MS));
      }
      expect((await runOf(project)).leaseUntil!.getTime()).toBeGreaterThan(first + 15 * 60_000);
      // Nobody else takes it meanwhile.
      const { attempts } = await runOf(project);
      await driveRun(context, project.id);
      expect((await runOf(project)).attempts).toBe(attempts);
      finish();
      await working;
      expect(await runOf(project)).toMatchObject({ step: "rendering", leaseUntil: null });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  /** Names a fault in the still of the scene that shows this. */
  const faultIn = (part: string, fault: string) => (question: string) => {
    const stills = JSON.parse(question.split("\n")[1]!) as { still: number }[];
    const found = stills.find((still) => JSON.stringify(still).includes(part));
    return { faults: found ? [{ still: found.still, fault, what: "The bars lie on the face.", caption: null }] : [] };
  };
  /** The scene with the bars, in another form. */
  const calmer = () => {
    const { operations: [operation], ...group } = goodAnswer().groups[4]!;
    const { scene } = operation as { scene: object };
    return { summary: "x", groups: [{ ...group, operations: [{ op: "add_scene", scene: { ...scene, layout: "speaker", heading: null, elements: [], reveals: [], framing: { move: "push_in", wordId: idsOf(4)[0] } } }] }] };
  };
  const scenesOf = (project: Project) => sent(project)[0]!.edl.scenes!.map(({ elements }) => elements.map(({ kind }) => kind).join("+"));

  it("looks at the finished edit, and gives a scene with a fault another idea", async () => {
    looks = [faultIn("comparison", "covers_face")];
    another = calmer();
    const project = await processed();
    await driveRun(context, project.id);
    expect(kinds()).toEqual(["story", "plan", "critic", "check", "plan", "check"]);
    expect(plans()[1]!.messages[0]!.content).toContain("The bars lie on the face.");
    // The second look is only about what is new.
    expect(asked[5]!.messages[0]!.images).toHaveLength(1);
    expect(scenesOf(project)).toEqual(["", "paper_stack", "", ""]);
    const { run, current } = await viewOf(project);
    expect(run).toMatchObject({ note: null, checks: { skipped: null, found: 1, fixed: 1 } });
    // The edit and its look are one version, so one step back undoes it.
    expect(await versionsOf(project.id)).toHaveLength(2);
    expect(current!.edl).toEqual(sent(project)[0]!.edl);
  });

  it("shows the speaker instead if the new idea has a fault too, or if there is none", async () => {
    looks = [faultIn("comparison", "covers_face"), () => ({ faults: [{ still: 1, fault: "unreadable", what: "x", caption: null }] })];
    another = calmer();
    const project = await processed();
    await driveRun(context, project.id);
    expect(scenesOf(project)).toEqual(["", "paper_stack", ""]);

    looks = [faultIn("comparison", "covers_face")];
    another = { summary: "x", groups: [] };
    const second = await processed();
    await driveRun(context, second.id);
    expect(scenesOf(second)).toEqual(["", "paper_stack", ""]);
    expect((await runOf(second)).checks).toMatchObject({ found: 1, fixed: 1 });

    // What is only weak stays, because nothing is better.
    looks = [faultIn("comparison", "weak")];
    const third = await processed();
    await driveRun(context, third.id);
    expect(scenesOf(third)).toContain("comparison+takeaway");
    expect((await runOf(third)).checks).toMatchObject({ found: 1, fixed: 0 });
  });

  it("compares the edit with the stills of its reference, if the style has them", async () => {
    const theme = Array.from({ length: 8 }, (_, index) => `REF${index}`);
    references = { "/styles/themes/paper/stills.json": () => Response.json({ stills: theme }) };
    let question = "";
    looks = [(asks) => {
      question = asks;
      return faultIn("comparison", "off_reference")(asks.slice(asks.indexOf("The stills:")));
    }];
    another = calmer();
    const project = await processed();
    await driveRun(context, project.id);
    // Six at most, first, and named as what they are. The edit has its own stills after them.
    const checks = asked.filter((one) => kindOf(one) === "check");
    expect(checks.map(({ system }) => system)).toEqual([CHECK_WITH_REFERENCE_SYSTEM, CHECK_WITH_REFERENCE_SYSTEM]);
    const images = checks[0]!.messages[0]!.images!.map(({ base64 }) => base64);
    expect(images.slice(0, 7)).toEqual([...theme.slice(0, 6), "AAAA"]);
    expect(question).toContain("The first 6 pictures are from the reference");
    expect(checks[1]!.messages[0]!.images).toHaveLength(7);
    // The scene gets another idea, and the records count every picture.
    expect(scenesOf(project)).toEqual(["", "paper_stack", "", ""]);
    const { checks: told } = await runOf(project);
    expect(told).toMatchObject({ skipped: null, stills: images.length - 6, found: 1, fixed: 1 });
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ step }) => step === "check").map(({ images: count }) => count).sort()).toEqual([images.length, 7].sort());
    // They are for the model alone.
    expect(JSON.stringify(tools.jobs)).not.toMatch(/styles\/themes|REF0/);
  });

  it("keeps a scene that is only unlike the reference if no idea is better, and checks as before without stills", async () => {
    references = { "/styles/themes/paper/stills.json": () => Response.json({ stills: ["REF"] }) };
    looks = [(asks) => faultIn("comparison", "off_reference")(asks.slice(asks.indexOf("The stills:")))];
    another = { summary: "x", groups: [] };
    const project = await processed();
    await driveRun(context, project.id);
    expect(scenesOf(project)).toContain("comparison+takeaway");
    expect((await runOf(project)).checks).toMatchObject({ found: 1, fixed: 0 });

    for (const answer of [undefined, () => new Response("{}"), () => new Response(null, { status: 500 })]) {
      references = answer ? { "/styles/themes/paper/stills.json": answer } : {};
      [asked, looks] = [[], [faultIn("comparison", "off_reference")]];
      const plain = await processed();
      await driveRun(context, plain.id);
      const [check] = asked.filter((one) => kindOf(one) === "check");
      expect(check!.system).toBe(CHECK_SYSTEM);
      expect(check!.messages[0]!.images!.every(({ base64 }) => base64 === "AAAA")).toBe(true);
      expect((await runOf(plain)).checks).toMatchObject({ skipped: null, found: 0 });
    }
  });

  it("moves a caption off a face, looks again, and moves it further if it has to", async () => {
    const onFace = (question: string) => {
      const stills = JSON.parse(question.split("\n")[1]!) as { still: number; shows: unknown }[];
      return { faults: stills.filter(({ shows }) => typeof shows === "string").map(({ still }) => ({ still, fault: "covers_face", what: "The caption lies on the mouth.", caption: "up" })) };
    };
    const quiet = () => ({ faults: [] });
    for (const [answers, steps] of [[[onFace, quiet], 1], [[onFace, onFace, quiet], 2], [[onFace, onFace, onFace], 2]] as const) {
      plan = { ...goodAnswer(), groups: [goodAnswer().groups[4]!] };
      looks = [...answers];
      asked = [];
      const project = await processed();
      await driveRun(context, project.id);
      expect(kinds()).toEqual(["story", "plan", "critic", ...answers.map(() => "check")]);
      expect(sent(project)[0]!.edl.captionStyle.positionY).toBe(72 - 12 * steps);
      const { found, fixed } = (await runOf(project)).checks!;
      expect(found).toBeGreaterThan(0);
      expect(fixed).toBe(answers.at(-1) === quiet ? found : 0);
    }
  });

  it("finishes the edit without a look, and says so", async () => {
    for (const [change, skipped] of [
      [() => (stillsOutcome = "refused"), "no_stills"], [() => (stillsOutcome = "broken"), "no_stills"], [() => (looks = [() => ({ nothing: 1 })]), "no_answer"],
    ] as const) {
      stillsOutcome = "drawn";
      change();
      const project = await processed();
      await driveRun(context, project.id);
      expect(await runOf(project)).toMatchObject({ step: "rendering", note: null, checks: { skipped, found: 0 } });
      expect(scenesOf(project)).toHaveLength(4);
    }
    asked = [];
    const blind = await processed();
    await driveRun({ ...context, chooseLlm: () => ({ ...llm, canSee: false }) }, blind.id);
    expect(kinds()).toEqual(["story", "plan", "critic"]);
    expect(await runOf(blind)).toMatchObject({ step: "rendering", checks: { skipped: "no_eyes" } });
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

describe("a graphic that a model draws", () => {
  const headOf = async (project: Project) => (await versionsOf(project.id)).find(({ versionNumber }) => versionNumber === 2)!.edlJson;
  const kindsIn = (edl: Awaited<ReturnType<typeof headOf>>) => edl.scenes!.flatMap(({ elements }) => elements.map(({ kind }) => kind));

  it("agrees with the worker on where its files are", () => {
    expect(graphicKeys("p", "j")).toEqual(workerKeys("p", "j"));
  });

  it("is written, drawn, looked at, filmed and exported", async () => {
    plan = withGraphic();
    const project = await processed();
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null, errorCode: null });
    expect(kinds()).toEqual(["story", "plan", "critic", "graphic", "graphic_look", "check"]);

    const [stills, film] = graphicJobs(project);
    expect(graphicJobs(project)).toHaveLength(2);
    expect([stills!.filmUrl, typeof film!.filmUrl]).toEqual([null, "string"]);
    expect([film!.source, film!.graphic]).toEqual([stills!.source, stills!.graphic]);
    // Frames from the start of the scene, and nothing of the source or its address.
    expect(film!.graphic.words.map(({ text }) => text)).toEqual(["Every", "single", "week."]);
    expect(film!.graphic.words[0]!.startFrame).toBe(0);
    expect(JSON.stringify([film!.source, film!.graphic])).not.toMatch(/Ms"|https?:/);
    const question = asked.find((one) => kindOf(one) === "graphic")!.messages[0]!.content;
    expect(question).toContain("A calendar whose days fill up with paper.");
    expect(question).not.toMatch(/Ms"|w_\d{4}|https?:/);

    const edl = await headOf(project);
    expect(kindsIn(drawnEdit(EdlV1Schema.parse(edl)))).toContain("generated");
    const [asset] = await db.select().from(projectAssets).where(eq(projectAssets.projectId, project.id));
    expect(asset).toMatchObject({ origin: "generated", contentType: "video/webm", status: "ready", description: "A calendar whose days fill up with paper.", normalizedKey: `derived/${project.id}/${film!.jobId}/graphic.webm` });
    expect(JSON.stringify([asset, edl])).not.toContain("function Drawing");
    const [render] = sent(project);
    expect(render!.assets).toMatchObject([{ assetId: asset!.id, contentType: "video/webm", bytes: 900, width: film!.graphic.width }]);
    expect((await viewOf(project)).assets).toMatchObject([{ kind: "graphic", origin: "generated" }]);

    // The summary has what it cost, apart from everything else.
    const [report] = await listRunReports(db, { owner: { userId: project.user.id } });
    expect(report).toMatchObject({ graphics: 1, worker: { graphics: 100 }, stages: { graphics: { calls: 2, output: { missing: 0 } } } });
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ stage }) => stage === "graphic").map(({ latencyMs, status }) => [latencyMs, status]).sort()).toEqual([[40, "success"], [60, "success"]]);
  });

  it.each([
    ["the code is refused", () => void drawn.push({ ok: false, drawMs: 1, code: "refused", problems: ['"fetch" is not allowed'] }), '"fetch\\" is not allowed'.replace('"', '\\"')],
    ["somebody sees a fault", () => void seen.push(["The text is cut off."]), "The text is cut off."],
    ["there is no code in the answer", () => void drawings.push("I cannot."), "no complete code"],
  ])("is corrected once if %s", async (_, spoil, told) => {
    plan = withGraphic();
    spoil();
    const project = await processed();
    await driveRun(context, project.id);
    const questions = asked.filter((one) => kindOf(one) === "graphic");
    expect(questions).toHaveLength(2);
    expect(questions[1]!.messages).toHaveLength(3);
    expect(questions[1]!.messages[2]!.content).toContain(told);
    expect(kindsIn(drawnEdit(await headOf(project)))).toContain("generated");
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ step }) => step === "graphic").map(({ retryCount }) => retryCount).sort()).toEqual([0, 1]);
  });

  it.each([
    ["the second try is bad too", () => void seen.push(["Cut off."], ["Still cut off."])],
    ["the film cannot be made", () => void (filmOutcome = "failed")],
  ])("gives way to the usual element if %s, and the edit goes on", async (_, spoil) => {
    plan = withGraphic();
    spoil();
    const project = await processed();
    await driveRun(context, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", note: null, errorCode: null });
    const edl = await headOf(project);
    expect(kindsIn(edl)).toContain("steps");
    expect(JSON.stringify(edl.scenes)).not.toContain('"generated"');
    expect(sent(project)[0]!.assets).toEqual([]);
    expect(asked.filter((one) => kindOf(one) === "graphic").length).toBeLessThanOrEqual(2);
    expect((await listRunReports(db, { owner: { userId: project.user.id } }))[0]).toMatchObject({ graphics: 0 });
  });

  it("is only checked by the worker if the model cannot see", async () => {
    plan = withGraphic();
    const project = await processed();
    await driveRun({ ...context, chooseLlm: () => ({ ...llm, canSee: false }) }, project.id);
    expect(kinds()).toEqual(["story", "plan", "critic", "graphic"]);
    expect(kindsIn(drawnEdit(await headOf(project)))).toContain("generated");
  });

  it("is drawn in the colors of the style, also of a private one", async () => {
    plan = withGraphic();
    const project = await processed();
    // As set_style leaves it in the document.
    const [version] = await versionsOf(project.id);
    const paper = findStyle("paper")!;
    const style = { ...paper, id: `own-${"a".repeat(32)}`, name: "Mine", colors: { ...paper.colors, paper: "#102030", ink: "#F0E0D0" } };
    await db.update(edlVersions).set({ edlJson: { ...version!.edlJson, style } }).where(eq(edlVersions.id, version!.id));
    await driveRun(context, project.id);
    expect(graphicJobs(project)[0]!.graphic).toMatchObject({ colors: { background: "#102030", text: "#F0E0D0" } });
    expect(kindsIn(drawnEdit(await headOf(project)))).toContain("generated");
  });

  it("gives way if the model or the worker cannot be reached", async () => {
    plan = withGraphic();
    const project = await processed();
    await driveRun({ ...context, send: async (input, init) => (new URL(String(input)).pathname === "/jobs/graphic" ? new Response(null, { status: 503 }) : send(input, init)) }, project.id);
    expect(await runOf(project)).toMatchObject({ step: "rendering", errorCode: null });
    expect(kindsIn(await headOf(project))).toContain("steps");
    const rows = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, project.id));
    expect(rows.filter(({ stage }) => stage === "graphic")).toMatchObject([{ status: "error" }]);
  });
});
