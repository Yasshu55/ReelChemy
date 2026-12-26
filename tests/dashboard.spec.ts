/// <reference lib="dom" />
// From the box on the dashboard to the finished video, with stand-ins for the
// AI, speech and storage and the real worker. Offline and free.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "../apps/web/tests/drizzle.ts";
import { editRuns, users } from "../apps/web/src/db/schema.ts";
import { probeMedia } from "../workers/media-worker/src/probe.ts";
import { addSession, routeStorage } from "./fixtures/browser.ts";
import { db, env, read } from "./fixtures/editor.ts";
import { imageFile } from "./fixtures/invoices.ts";
import { mediaTools } from "./fixtures/media.ts";
import { STAND_IN } from "./fixtures/offline-fetch.ts";
import { makeBundle } from "./fixtures/render-browser.ts";
import { paragraphs, requireClip } from "./fixtures/speech.ts";

test.describe.configure({ timeout: 420_000 });

/** The stand-in for speech returns the words of this clip. */
const clipFile = requireClip();
/** The IDs of its second sentence. */
const spoken = paragraphs.join(" ").split(/\s+/).map((text, index) => ({ text, id: `w_${String(index + 1).padStart(4, "0")}` }));
const ends = spoken.flatMap(({ text }, index) => (/[.!?]$/.test(text) ? [index + 1] : []));
const sentence = spoken.slice(ends[0], ends[1]).map(({ id }) => id);
const box = (page: Page) => page.getByRole("region", { name: "Upload a video" });
const card = (page: Page) => page.getByRole("region", { name: "Your video" });

async function openDashboard(page: Page) {
  const userId = randomUUID();
  await db.insert(users).values({ id: userId, email: `${userId}@e2e.test` });
  await addSession(page.context(), env, userId);
  await routeStorage(page.context(), { upload: clipFile, picture: imageFile });
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.goto("/dashboard");
  return problems;
}

test("turns a video, a picture and a wish into a finished MP4", async ({ page }) => {
  await makeBundle();
  const plan = {
    summary: "One doubtful cut and one strong word.",
    groups: [
      { kind: "cut", reason: "This may be said twice.", uncertain: true, needs: [], operations: [{ op: "toggle_words_deleted", wordIds: sentence, deleted: true }] },
      { kind: "captions", reason: "The strongest word.", uncertain: false, needs: [], operations: [{ op: "set_word_emphasis", wordIds: ["w_0002"], emphasis: "accent" }] },
    ],
  };
  await fetch(`${STAND_IN}/control`, { method: "PUT", body: JSON.stringify({ replies: [JSON.stringify(plan)] }) });
  const problems = await openDashboard(page);
  const create = box(page).getByRole("button", { name: "Create video" });
  await expect(create).toBeDisabled();

  await box(page).locator('input[type="file"]').first().setInputFiles(clipFile);
  await box(page).locator('input[type="file"]').nth(1).setInputFiles([imageFile]);
  await box(page).getByRole("textbox", { name: /shows$/ }).fill("My unpaid invoices");
  await box(page).getByRole("textbox", { name: "What you want" }).fill("Keep it calm");
  await box(page).getByRole("radio", { name: "Studio Cards" }).check({ force: true });
  await page.screenshot({ path: test.info().outputPath("box.png"), fullPage: true });
  await create.click();
  await expect(box(page).getByRole("status")).toContainText("Processing has started.", { timeout: 60_000 });

  // The page follows by itself.
  await expect(card(page).getByRole("list", { name: "Progress" })).toContainText("Listening to your words", { timeout: 40_000 });
  await expect(card(page).getByRole("progressbar")).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: test.info().outputPath("progress.png"), fullPage: true });
  await expect(card(page).getByRole("status")).toHaveText("Your video is ready.", { timeout: 240_000 });
  await expect(card(page)).toContainText("The AI was not sure about one cut and left it out.");
  await expect.poll(() => card(page).locator("video").evaluate((video: HTMLVideoElement) => video.videoHeight)).toBe(1920);
  await page.screenshot({ path: test.info().outputPath("result.png"), fullPage: true });

  const id = new URL(page.url()).searchParams.get("project")!;
  const project = await read(page, id);
  expect(project.versions).toHaveLength(2);
  expect(project.assets).toMatchObject([{ description: "My unpaid invoices", status: "ready" }]);
  expect(project.run).toMatchObject({ mode: "full", style: "studio-cards", note: null });
  expect(project.current!.edl.style).toMatchObject({ id: "studio-cards", name: "Studio Cards" });
  const { asked } = (await (await fetch(`${STAND_IN}/control`)).json()) as { asked: unknown[] };
  expect(JSON.stringify(asked)).toContain("Keep it calm");
  expect(JSON.stringify(asked)).toContain("# Studio Cards");

  const folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-dashboard-"));
  try {
    const [download] = await Promise.all([page.waitForEvent("download"), card(page).getByRole("button", { name: "Download MP4" }).click()]);
    const file = path.join(folder, "made.mp4");
    await download.saveAs(file);
    expect(await probeMedia({ ...mediaTools } as never, file, { signal: AbortSignal.timeout(30_000) })).toMatchObject({ video: { width: 1080, height: 1920 } });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }

  // What Wikimedia had for a clip can be seen, with what the AI made of it.
  await expect(card(page).getByText("What Wikimedia found")).toHaveCount(0);
  const [run] = await db.select().from(editRuns).where(eq(editRuns.projectId, id));
  const still = "https://upload.wikimedia.org/wikipedia/commons/thumb/a/ab/A.jpg/500px-A.jpg";
  const option = (title: string, state: "chosen" | "rejected" | "unseen") => ({ title, state, isVideo: true, stillUrl: still, pageUrl: `https://commons.wikimedia.org/wiki/File:${title}` });
  const clips = [
    { search: "pile of invoices", says: "Every week", outcome: "chosen" as const, why: "It shows the paper.", options: [option("A.webm", "rejected"), option("B.webm", "chosen"), option("C.webm", "unseen")] },
    { search: "old clock", says: "", outcome: "no_answer" as const, why: "", options: [] },
  ];
  await db.update(editRuns).set({ checks: { ...run!.checks!, clips } }).where(eq(editRuns.projectId, id));
  await page.route("https://upload.wikimedia.org/**", (route) => route.fulfill({ path: imageFile, contentType: "image/png" }));
  await page.reload();
  await card(page).getByText("What Wikimedia found").click();
  const [invoices, clock] = [clips[0]!, clips[1]!].map(({ search }) => card(page).getByRole("listitem", { name: search, exact: true }));
  await expect(invoices!).toContainText("The AI chose one of 2. It shows the paper.");
  await expect(invoices!.getByRole("link")).toHaveText(["Rejected, video", "Chosen, video", "Not loaded, video"]);
  await expect(invoices!.getByRole("link").nth(1)).toHaveAttribute("href", "https://commons.wikimedia.org/wiki/File:B.webm");
  await expect(clock!).toContainText("Wikimedia gave no answer");
  await page.screenshot({ path: test.info().outputPath("clips.png"), fullPage: true });

  // The doubtful cut waits in the editor.
  await card(page).getByRole("link", { name: "Edit this video" }).click();
  const cuts = page.getByRole("region", { name: "Cuts to decide" });
  await expect(cuts).toContainText("This may be said twice.", { timeout: 60_000 });
  await cuts.getByRole("button", { name: "Cut it" }).click();
  await expect(cuts).toHaveCount(0);
  expect((await read(page, id)).current!.edl.words.find((word) => word.id === sentence[0])).toMatchObject({ deleted: true });
  expect(problems).toEqual([]);
});

test("explains what is wrong with a file before anything is sent", async ({ page }) => {
  const problems = await openDashboard(page);
  const files = box(page).locator('input[type="file"]');
  await files.first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("x") });
  await box(page).getByRole("button", { name: "Create video" }).click();
  await expect(box(page).getByRole("alert")).toHaveText("Please choose an MP4, MOV or WebM file.");
  await files.nth(1).setInputFiles({ name: "empty.png", mimeType: "image/png", buffer: Buffer.alloc(0) });
  await expect(box(page).getByRole("alert")).toHaveText("empty.png: That file is empty.");
  await expect(page.getByRole("region", { name: "Your projects" })).toContainText("No projects yet.");
  // Captions need no pictures and no model.
  await box(page).getByRole("combobox", { name: "Edit" }).selectOption("captions");
  await expect(box(page).getByRole("combobox", { name: "AI model" })).toHaveCount(0);
  await expect(box(page).getByRole("textbox", { name: "What you want" })).toBeDisabled();
  expect(problems).toEqual([]);
});
