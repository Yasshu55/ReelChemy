// The outlines for the preview on an in-process Postgres. No network is used.
import { applyPatch, compileInitialEdl, type EdlV1, giantStretches, normalizeWords, type Stretch } from "@reelchemy/edl";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, expect, it } from "vitest";
import { cutouts, edlVersions, projects } from "../src/db/schema.ts";
import { cutoutKey, type CutoutsView, prepareCutouts, receiveCutoutEvent } from "../src/lib/cutouts.ts";
import { respond } from "../src/lib/http.ts";
import { signedHeaders } from "../src/lib/webhook.ts";
import type { CutoutEvent } from "../../../workers/media-worker/src/cutout/job.ts";
import { fakeEnv } from "./fixtures.ts";
import { historyTools } from "./history.ts";
import { createTestDb } from "./pglite.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
afterAll(() => client.close());
const tools = historyTools(env, db);
afterEach(() => tools.reset());

type Project = Awaited<ReturnType<typeof tools.readyProject>>;
type CutoutJob = { jobId: string; projectId: string; stretches: Stretch[]; masterUrl: string; outputUrl: string; views: unknown[]; callbackUrl: string };

const heard = normalizeWords(Array.from({ length: 10 }, (_, i) => ({ text: `word${i}`, startMs: i * 400, endMs: i * 400 + 400, confidence: 1, isFiller: false })), 4_000);
if (!heard.ok) throw new Error(heard.error.message);
const { words } = heard;
const analysis = { sourceDurationMs: 4_000, silences: [] };

/** Puts an edit with giant words into the current version. */
async function withGiant(project: Project, faces = [{ x: 40, y: 20, width: 15, height: 20 }]): Promise<EdlV1> {
  const scene = {
    firstWordId: words[0]!.id, lastWordId: words.at(-1)!.id, purpose: "x", layout: "speaker", framing: { move: "hold", wordId: null }, heading: null,
    elements: [{ kind: "giant", version: 1, wordIds: [words[0]!.id] }], reveals: [], returnsTo: null,
  };
  const before = compileInitialEdl(words, analysis, "gentle", { picture: { width: 1_920, height: 1_080 }, shots: [{ startMs: 0, endMs: 4_000, faces }] });
  const result = applyPatch(before, { summary: "x", operations: [{ op: "add_scene", scene }] } as never, analysis, "r", { requestedBy: "director" });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  await db.update(edlVersions).set({ edlJson: result.edl }).where(eq(edlVersions.id, await tools.head(project.id)));
  return result.edl;
}

async function ask({ id, user }: Pick<Project, "id" | "user">, origin = env.APP_ORIGIN) {
  const request = new Request(`${env.APP_ORIGIN}/api/projects/${id}/cutouts`, { method: "POST", headers: { origin, cookie: user.cookie } });
  const response = await respond(() => prepareCutouts(request, id, { env, db, send: tools.send }));
  return { status: response.status, ...((await response.json()) as CutoutsView & { error?: string }) };
}
const jobsOf = ({ id }: Pick<Project, "id">) => tools.jobs.filter((job) => job.projectId === id && job.kind === "cutout") as unknown as CutoutJob[];
async function tell(event: CutoutEvent & { jobId: string }, key = env.WORKER_CALLBACK_KEY) {
  const path = "/api/webhooks/worker/cutout";
  const body = Buffer.from(JSON.stringify(event));
  const headers = signedHeaders(key, { method: "POST", path, jobId: event.jobId, body });
  const response = await respond(() => receiveCutoutEvent(new Request(`${env.APP_ORIGIN}${path}`, { method: "POST", headers, body }), { env, db }));
  return { status: response.status, ...((await response.json()) as { outcome?: string; error?: string }) };
}
const made = ({ jobId, projectId, stretches }: CutoutJob) => ({
  type: "succeeded" as const, jobId, latencyMs: 5, outputKey: cutoutKey(projectId, jobId),
  parts: stretches.map((stretch, index) => ({ ...stretch, offset: index * 1_000, isGood: true, heads: [{ x: 1, y: 2, width: 3, height: 4 }] })),
});
const failed = ({ jobId }: CutoutJob) => ({ type: "failed" as const, jobId, latencyMs: 5, errorCode: "cutout_failed" });

it("makes the outline of a video with giant words once, and then only links to it", async () => {
  const project = await tools.readyProject();
  expect(await ask(project)).toEqual({ status: 200, isRunning: false, cutouts: [] });
  const edl = await withGiant(project);
  // Two tabs at once make one job.
  expect(await Promise.all([ask(project), ask(project)])).toEqual(Array(2).fill({ status: 200, isRunning: true, cutouts: [] }));
  expect(jobsOf(project)).toHaveLength(1);
  const [job] = jobsOf(project);
  expect(job).toMatchObject({ stretches: giantStretches(edl), views: edl.views, picture: edl.meta.picture, callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/cutout` });
  const { playbackKey } = await tools.row(project.id);
  expect(new URL(job!.masterUrl).pathname).toBe(`/${env.R2_BUCKET}/${playbackKey}`);
  expect(new URL(job!.outputUrl).pathname).toBe(`/${env.R2_BUCKET}/${cutoutKey(project.id, job!.jobId)}`);
  expect(new URL(job!.outputUrl).searchParams.get("X-Amz-SignedHeaders")).toBe("content-type;host;if-none-match");

  const event = made(job!);
  expect(await tell(event)).toEqual({ status: 200, outcome: "recorded" });
  expect(await tell(event)).toEqual({ status: 200, outcome: "duplicate" });
  expect(await tell(failed(job!))).toMatchObject({ status: 409, error: "stale_attempt" });
  const ready = await ask(project);
  expect(ready).toMatchObject({ status: 200, isRunning: false, cutouts: [{ parts: event.parts }] });
  expect(new URL(ready.cutouts[0]!.url).pathname).toBe(`/${env.R2_BUCKET}/${event.outputKey}`);
  expect(jobsOf(project)).toHaveLength(1);
});

it("believes only a signed ending that holds what was asked for", async () => {
  const project = await tools.readyProject();
  await withGiant(project);
  await ask(project);
  const [job] = jobsOf(project);
  const event = made(job!);
  expect(await tell(event, Buffer.alloc(32, 1).toString("base64url"))).toMatchObject({ status: 401 });
  expect(await tell({ ...event, outputKey: cutoutKey(crypto.randomUUID(), job!.jobId) })).toMatchObject({ status: 400 });
  expect(await tell({ ...event, parts: event.parts.map((part) => ({ ...part, endFrame: part.endFrame - 1 })) })).toMatchObject({ status: 400 });
  expect(await tell({ ...event, jobId: crypto.randomUUID() })).toMatchObject({ status: 409 });
  expect(await tell(event)).toMatchObject({ outcome: "recorded" });
});

it("tries a second time after a failure or a silent worker, and then leaves the words in front", async () => {
  const project = await tools.readyProject();
  await withGiant(project);
  await ask(project);
  expect(await tell(failed(jobsOf(project)[0]!))).toMatchObject({ outcome: "recorded" });
  expect(await ask(project)).toMatchObject({ isRunning: true });
  await db.update(cutouts).set({ deadline: new Date(0) }).where(eq(cutouts.id, jobsOf(project)[1]!.jobId));
  expect(await ask(project)).toEqual({ status: 200, isRunning: false, cutouts: [] });
  expect(await tell(made(jobsOf(project)[1]!))).toMatchObject({ status: 409 });
  expect(jobsOf(project)).toHaveLength(2);
});

it("starts nothing where nobody is seen", async () => {
  const project = await tools.readyProject();
  await withGiant(project, []);
  expect(await ask(project)).toEqual({ status: 200, isRunning: false, cutouts: [] });
  expect(jobsOf(project)).toEqual([]);
});

it("is only for the owner, from this site, while the video is there", async () => {
  const project = await tools.readyProject();
  await withGiant(project);
  const stranger = await tools.newUser();
  expect(await ask({ id: project.id, user: stranger })).toMatchObject({ status: 404 });
  expect(await ask(project, "https://evil.example")).toMatchObject({ status: 403 });
  await db.update(projects).set({ mediaExpiresAt: new Date() }).where(eq(projects.id, project.id));
  expect(await ask(project)).toMatchObject({ status: 410, error: "media_expired" });
  expect(jobsOf(project)).toEqual([]);
});
