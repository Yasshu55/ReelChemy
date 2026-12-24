/// <reference lib="dom" />
// The whole path with the worker on Modal and the real database, storage,
// speech and AI. The web app runs on this computer behind a tunnel, so nothing
// is deployed to production. It deletes what it made.
//
// This uses paid speech and AI credit and Modal compute. See docs/modal.md.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "../apps/web/tests/drizzle.ts";
import { pipelineRuns, projects, renderJobs, users } from "../apps/web/src/db/schema.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { buildSchedule } from "../packages/edl/src/index.ts";
import { addSession } from "./fixtures/browser.ts";
import { db, downloadExport, env, exportPanel, open, read } from "./fixtures/editor.ts";
import { readMarks } from "./fixtures/markers.ts";
import { exportAndCompare, note, operations } from "./fixtures/parity.ts";
import { removeUsers, startSession } from "./fixtures/project.ts";
import { requireClip } from "./fixtures/speech.ts";

const cloud = env.WORKER_ORIGIN.endsWith(".modal.run") && Boolean(env.WORKER_CALLBACK_ORIGIN);
test.skip(!cloud, "Needs the worker on Modal, see docs/modal.md.");
test.describe.configure({ mode: "serial", timeout: 15 * 60_000 });

const made: string[] = [];
let folder = "";
test.beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-modal-"));
});
test.afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
  if (cloud) await removeUsers({ env, db }, made);
});

const saved = (page: Page) => page.getByRole("region", { name: "History" }).getByRole("status");
const runsOf = (id: string) => db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id));

test("the endpoint accepts only the web app's signature", async () => {
  expect((await fetch(`${env.WORKER_ORIGIN}/health`)).status).toBe(200);
  const jobId = randomUUID();
  const body = Buffer.from(JSON.stringify({ jobId, kind: "render", deadline: new Date(Date.now() + 60_000), callbackUrl: "https://evil.example/" }));
  const post = (headers: Record<string, string>) =>
    fetch(`${env.WORKER_ORIGIN}/jobs/render`, { method: "POST", headers, body }).then(({ status }) => status);
  const signed = { method: "POST", path: "/jobs/render", jobId, body };
  expect(await post({})).toBe(401);
  expect(await post(signedHeaders(env.WORKER_CALLBACK_KEY, signed))).toBe(401);
  expect(await post(signedHeaders(env.WORKER_DISPATCH_KEY, signed))).toBe(403);
});

test("a cloud export shows and sounds like the preview", async ({ page }) => {
  const { id, userId, edl, problems } = await open(page, {}, { operations });
  made.push(userId);
  await exportAndCompare(page, edl, folder, { sameFonts: false });
  const [run] = await runsOf(id);
  expect(run).toMatchObject({ stage: "render", status: "success" });
  note("cloud render", { renderMs: run!.latencyMs });
  expect(problems).toEqual([]);
});

test("a clip goes from upload to a signed download", async ({ page, browser }) => {
  const [owner, stranger] = [randomUUID(), randomUUID()];
  made.push(owner, stranger);
  await db.insert(users).values([owner, stranger].map((id) => ({ id, email: `${id}@e2e.test` })));
  await startSession(page.context(), { env, db }, owner);
  await page.goto("/dashboard");
  await page.locator('input[type="file"]').first().setInputFiles(requireClip());
  await page.getByRole("combobox", { name: "Edit" }).selectOption("captions");
  await page.getByRole("button", { name: "Create video" }).click();
  await expect(page.getByRole("region", { name: "Upload a video" })).toContainText("Processing has started.", { timeout: 180_000 });
  const entry = page.getByRole("region", { name: "Your projects" }).getByRole("listitem").first();
  await expect(entry).toContainText("Ready", { timeout: 6 * 60_000 });
  await entry.getByRole("link", { name: "Edit" }).click();
  await expect(saved(page)).toHaveText("Version 1 saved", { timeout: 60_000 });
  const [project] = await db.select().from(projects).where(eq(projects.userId, owner));
  const id = project!.id;

  // By hand: remove the first word that is still in the video.
  const first = (await read(page, id)).current!.edl.words.find((word) => !word.deleted)!;
  await page.getByRole("region", { name: "Transcript" }).getByRole("button", { name: first.text, exact: true }).first().click();
  await page.getByRole("group", { name: "Selected words" }).getByRole("button", { name: "Remove words" }).click();
  await expect(saved(page)).toHaveText("Version 2 saved", { timeout: 30_000 });
  // By asking.
  await page.getByLabel("What should change?").fill("Make the captions yellow");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(saved(page)).toHaveText("Version 3 saved", { timeout: 90_000 });
  const { edl } = (await read(page, id)).current!;

  await exportPanel(page).getByRole("button", { name: "Export version 3" }).click();
  await expect(exportPanel(page).getByRole("status")).toHaveText("Version 3 is ready.", { timeout: 10 * 60_000 });
  const file = path.join(test.info().outputPath(), "cloud-export.mp4");
  await downloadExport(page, file);
  expect(readMarks(file)).toHaveLength(buildSchedule(edl.keepSegments).durationInFrames);

  // Another account sees nothing of it.
  const [job] = await db.select().from(renderJobs).where(eq(renderJobs.projectId, id));
  const other = await browser.newContext();
  await addSession(other, env, stranger);
  for (const url of [`/api/projects/${id}`, `/api/projects/${id}/render/${job!.id}`]) {
    expect((await other.request.get(url)).status()).toBe(404);
  }
  const start = await other.request.post(`/api/projects/${id}/render`, {
    headers: { origin: env.APP_ORIGIN },
    data: { requestId: randomUUID(), versionId: job!.edlVersionId },
  });
  expect(start.status()).toBe(404);
  await other.close();

  const runs = await runsOf(id);
  expect(runs.map(({ stage, status }) => [stage, status]).sort()).toEqual([["ai_patch", "success"], ["ingest", "success"], ["render", "success"]]);
  note("cloud times", Object.fromEntries(runs.map(({ stage, latencyMs }) => [stage, latencyMs])));
});

test("a failure in the cloud is recorded and explained", async ({ page }) => {
  const { id, userId } = await open(page);
  made.push(userId);
  // The worker finds no file there.
  await db.update(projects).set({ audioKey: `derived/${id}/${randomUUID()}/audio.wav` }).where(eq(projects.id, id));
  await exportPanel(page).getByRole("button", { name: "Export version 1" }).click();
  await expect(exportPanel(page).getByRole("alert")).toContainText("This video was deleted after 7 days.", { timeout: 3 * 60_000 });
  expect(await runsOf(id)).toMatchObject([{ stage: "render", status: "error", errorCode: "download_source_missing" }]);
});
