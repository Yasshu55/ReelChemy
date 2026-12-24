/// <reference lib="dom" />
// From a raw clip to an approved export, with a stand-in for the AI and the
// real worker, Remotion and FFmpeg. Offline and free.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "../apps/web/tests/drizzle.ts";
import { edlVersions, pipelineRuns, renderJobs } from "../apps/web/src/db/schema.ts";
import { buildSchedule, sceneStatus } from "../packages/edl/src/index.ts";
import { probeMedia } from "../workers/media-worker/src/probe.ts";
import type { StorageOptions } from "./fixtures/browser.ts";
import { db, downloadExport, exportPanel, frameOf, open, position, read } from "./fixtures/editor.ts";
import { idsOf, imageFile } from "./fixtures/invoices.ts";
import { mediaTools } from "./fixtures/media.ts";
import { STAND_IN } from "./fixtures/offline-fetch.ts";
import { goodAnswer } from "./fixtures/plan.ts";
import { makeBundle } from "./fixtures/render-browser.ts";

test.describe.configure({ timeout: 120_000 });

const panel = (page: Page) => page.getByRole("region", { name: "Auto Edit", exact: true });
const idea = (page: Page, title: string) => panel(page).getByRole("listitem", { name: title, exact: true });
const press = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true }).click();
const chosen = (page: Page, title: string) => idea(page, title).getByRole("checkbox");
const saved = (page: Page) => page.getByRole("region", { name: "History" }).getByRole("status");

/** Sets what the AI answers next. */
const prepare = (replies: object[], delayMs = 0) =>
  fetch(`${STAND_IN}/control`, {
    method: "PUT",
    body: JSON.stringify({ replies: replies.map((reply) => JSON.stringify(reply)), delayMs }),
  });
const asked = async () => ((await (await fetch(`${STAND_IN}/control`)).json()) as { asked: unknown[] }).asked.length;

async function suggest(page: Page) {
  await press(page, "Suggest an edit");
  // The dev server compiles the routes on their first use.
  await expect(idea(page, "Scene 1")).toBeVisible({ timeout: 40_000 });
}

test("turns a raw clip into an approved export", async ({ page }) => {
  test.setTimeout(480_000);
  await makeBundle();
  await prepare([goodAnswer()]);
  const { id, edl: raw, problems } = await open(page, {}, { clip: "invoices" });
  await suggest(page);

  // Everything the user needs to decide is on the page, and nothing happened yet.
  await expect(panel(page).getByRole("listitem")).toHaveCount(6);
  await expect(idea(page, "Cut 1").locator("del")).toHaveText(["It", "took", "me", "forty,"]);
  await expect(idea(page, "Captions")).toContainText("“forty minutes”");
  await expect(idea(page, "Scene 3")).toContainText("Bars for 40 min and 10 min, and the difference: 30 min.");
  await expect(idea(page, "Scene 3")).toContainText("Two bars make the saving clear at once.");
  await expect(idea(page, "Scene 2")).toContainText("shows none of yours");
  await expect(panel(page)).toContainText("6 of 6 chosen");
  expect((await read(page, id)).versions).toHaveLength(1);

  // Both sides of the cut can be heard. Afterwards the saved video is back.
  const total = page.getByRole("region", { name: "Preview" }).getByText(/ \/ /);
  const length = await total.textContent().then((text) => text!.split(" / ")[1]);
  await idea(page, "Cut 1").getByRole("button", { name: "Hear the cut" }).click();
  const playing = page.getByRole("region", { name: "Preview" }).getByRole("status").filter({ hasText: "Cut 1" });
  await expect(playing).toContainText("Cut 1: with the cut");
  await expect(total).not.toContainText(`/ ${length}`);
  await expect.poll(() => frameOf(page)).toBeGreaterThan(30);
  await expect(playing).toHaveCount(0, { timeout: 20_000 });
  await expect(total).toContainText(`/ ${length}`);
  await idea(page, "Cut 1").getByRole("button", { name: "Hear it now" }).click();
  await expect(playing).toContainText("Cut 1: how it is now");
  await playing.getByRole("button", { name: "Stop" }).click();
  await expect(playing).toHaveCount(0);

  // One scene changes without the AI. The rest stays, also after a reload.
  await idea(page, "Scene 2").getByRole("button", { name: "Keep me in the corner" }).click();
  await expect(idea(page, "Scene 2")).toContainText("You small in the corner.");
  await page.reload();
  await expect(idea(page, "Scene 2")).toContainText("You small in the corner.");
  await expect(idea(page, "Scene 3")).toContainText("Only the graphic, with your voice.");
  await chosen(page, "Scene 4").uncheck();
  await expect(panel(page)).toContainText("5 of 6 chosen");
  expect(await asked()).toBe(1);

  await press(page, "Approve & export");
  await expect(panel(page)).toContainText("Your edit is ready.", { timeout: 40_000 });
  await expect(saved(page)).toHaveText("Version 2 saved");
  const { current, versions, proposal } = await read(page, id);
  const { edl } = current!;
  expect(proposal).toBeNull();
  expect(versions).toHaveLength(2);
  expect(edl.scenes?.map(({ layout }) => layout)).toEqual(["speaker", "corner", "graphic"]);
  expect([...sceneStatus(edl).values()].every(({ active }) => active)).toBe(true);
  expect(edl.words.filter(({ deleted }) => deleted).map(({ id: word }) => word)).toEqual(idsOf(2));

  // The export is the approved version, and it runs without another click.
  await expect(exportPanel(page).getByRole("status")).toContainText("Exporting version 2");
  await expect(exportPanel(page).getByRole("status")).toHaveText("Version 2 is ready.", { timeout: 360_000 });
  const [version] = (await db.select().from(edlVersions).where(eq(edlVersions.projectId, id))).filter(({ versionNumber }) => versionNumber === 2);
  expect(await db.select().from(renderJobs).where(eq(renderJobs.projectId, id))).toMatchObject([{ edlVersionId: version!.id, status: "completed" }]);
  expect(version).toMatchObject({ source: "ai_director" });
  const folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-auto-edit-"));
  try {
    const file = process.env.KEEP_EXPORT ?? path.join(folder, "export.mp4");
    await downloadExport(page, file);
    const media = await probeMedia(mediaTools, file, { signal: AbortSignal.timeout(20_000) });
    expect(media).toMatchObject({ video: { width: 1080, height: 1920 } });
    expect(Math.abs(media.durationMs - (buildSchedule(edl.keepSegments).durationInFrames * 1_000) / 30)).toBeLessThan(80);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }

  // One undo takes back all of it.
  await page.getByRole("region", { name: "History" }).getByRole("button", { name: "Undo" }).click();
  await expect(saved(page)).toHaveText("Version 1 saved");
  expect((await read(page, id)).current!.edl).toEqual(raw);
  const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id));
  expect(runs.map(({ stage, status }) => `${stage} ${status}`).sort()).toEqual(["ai_plan success", "render success"]);
  expect(await asked()).toBe(1);
  expect(problems).toEqual([]);
});

test("shows the user's picture, swaps it, and asks for another idea", async ({ page }) => {
  const storage: StorageOptions = { upload: imageFile };
  const { id, problems } = await open(page, storage, { clip: "invoices" });
  const images = page.getByRole("region", { name: "Images", exact: true });
  for (const [index, name] of ["My unpaid invoices", "The folder on my desk"].entries()) {
    await images.getByLabel("Picture", { exact: true }).setInputFiles(imageFile);
    await images.getByLabel("What does the picture show?").fill(name);
    await images.getByRole("button", { name: "Add" }).click();
    await expect(images.getByRole("listitem").nth(index)).toContainText("Ready", { timeout: 40_000 });
  }
  // A copy, because the other tests share its scenes.
  const answer = structuredClone(goodAnswer());
  const scene = (answer.groups[3]!.operations[0] as { scene: object }).scene;
  Object.assign(scene, { elements: [{ kind: "asset", assetId: "image_1", treatment: "card" }] });
  // A cut that takes something out of the story.
  answer.groups.push({ ...answer.groups[0]!, reason: "Shorter.", operations: [{ op: "toggle_words_deleted", wordIds: idsOf(1), deleted: true }] });
  const other = {
    summary: "Another idea.",
    groups: [{
      kind: "scene", reason: "Your own words are strong enough.",
      operations: [{
        op: "add_scene",
        scene: {
          firstWordId: idsOf(6)[0], lastWordId: idsOf(6).at(-1), purpose: "End on the result", layout: "speaker", heading: null,
          elements: [{ kind: "takeaway", version: 1, wordIds: idsOf(6, 3, 5) }],
        },
      }],
    }],
  };
  await prepare([answer, other]);
  await suggest(page);
  await expect(idea(page, "Scene 2")).toContainText("“My unpaid invoices”");
  await expect(idea(page, "Scene 2").locator("svg image")).toHaveAttribute("href", /^blob:/);

  // A doubtful cut waits for a yes, because it would take the words of a scene away.
  await expect(chosen(page, "Cut 1")).toBeChecked();
  await expect(chosen(page, "Cut 2")).not.toBeChecked();
  await expect(idea(page, "Cut 2")).toContainText("Please listen first.");
  await chosen(page, "Cut 2").check();
  await expect(idea(page, "Scene 2")).toContainText("The words of this scene are cut.");
  await expect(idea(page, "Scene 2").getByRole("alert")).toContainText("does not work with the ideas you chose");
  await expect(panel(page).getByRole("button", { name: "Approve selected" })).toBeDisabled();
  await chosen(page, "Cut 2").uncheck();
  await expect(idea(page, "Scene 2").getByRole("alert")).toHaveCount(0);

  await idea(page, "Scene 2").getByLabel("Swap the picture").selectOption({ label: "The folder on my desk" });
  await expect(idea(page, "Scene 2")).toContainText("“The folder on my desk”");
  await idea(page, "Scene 4").getByRole("button", { name: "Try another idea" }).click();
  await idea(page, "Scene 4").getByLabel("What would you like instead?").fill("Put my last words on screen");
  await idea(page, "Scene 4").getByRole("button", { name: "Ask", exact: true }).click();
  await expect(idea(page, "Scene 4")).toContainText("Your own words are strong enough.");
  await expect(idea(page, "Scene 4")).toContainText("Large text“evenings back”");

  await press(page, "Approve selected");
  await expect(saved(page)).toHaveText("Version 2 saved", { timeout: 40_000 });
  await expect(exportPanel(page).getByRole("button", { name: "Export version 2" })).toBeEnabled();
  const { current, assets } = await read(page, id);
  expect(current!.edl.scenes![1]!.elements[0]).toMatchObject({ assetId: assets.find(({ description }) => description === "The folder on my desk")!.id });
  expect(await asked()).toBe(2);
  expect(problems).toEqual([]);
});

test("reads other figures from what is said", async ({ page }) => {
  const [forty, thirty] = [idsOf(3, 3, 4), idsOf(5, 1, 2)];
  await prepare([goodAnswer()]);
  const { id, problems } = await open(page, {}, {
    clip: "invoices",
    operations: [
      { op: "update_word_text", wordId: forty[0]!, text: "ninety" },
      { op: "update_word_text", wordId: thirty[0]!, text: "eighty" },
    ],
  });
  await suggest(page);
  await expect(idea(page, "Scene 3")).toContainText("Bars for 90 min and 10 min, and the difference: 80 min.");
  await press(page, "Approve selected");
  await expect(saved(page)).toHaveText("Version 2 saved", { timeout: 40_000 });
  // The chart itself, near the end of its scene.
  const { edl } = (await read(page, id)).current!;
  const chart = sceneStatus(edl).get(edl.scenes![2]!.id)!;
  await position(page).fill(String(chart.active ? chart.endFrame - 3 : 0));
  const player = page.locator(".__remotion-player");
  for (const text of ["90", "10", "80"]) await expect(player).toContainText(text);
  expect(problems).toEqual([]);
});

test("cancels, fails, goes out of date and is dismissed without touching the video", async ({ page }) => {
  await prepare([goodAnswer()], 4_000);
  const { id, edl, problems } = await open(page, {}, { clip: "invoices" });
  await press(page, "Suggest an edit");
  await expect(panel(page).getByRole("status")).toContainText("planning your edit");
  await expect.poll(asked, { timeout: 40_000 }).toBe(1);
  // It goes on without the page, and the page finds it again.
  await page.reload();
  await expect(panel(page).getByRole("status")).toContainText("planning your edit");
  await press(page, "Cancel");
  await expect(panel(page).getByRole("button", { name: "Suggest an edit" })).toBeVisible();

  await prepare([{ summary: "Nothing to do.", groups: [] }]);
  await press(page, "Suggest an edit");
  await expect(panel(page).getByRole("alert")).toContainText("found nothing to improve", { timeout: 40_000 });

  await prepare([goodAnswer()]);
  await suggest(page);
  await expect(panel(page).getByRole("alert")).toHaveCount(0);
  const transcript = page.getByRole("region", { name: "Transcript" });
  await transcript.getByRole("button", { name: "Every", exact: true }).click();
  await page.getByRole("group", { name: "Selected words" }).getByRole("button", { name: "Handwriting" }).click();
  await expect(panel(page)).toContainText("it no longer fits");
  await expect(idea(page, "Scene 1")).toHaveCount(0);
  await page.getByRole("region", { name: "History" }).getByRole("button", { name: "Undo" }).click();
  await expect(idea(page, "Scene 1")).toBeVisible();

  await press(page, "Dismiss");
  await expect(panel(page).getByRole("button", { name: "Suggest an edit" })).toBeVisible();
  const project = await read(page, id);
  expect(project.proposal).toBeNull();
  expect(project.current!.edl).toEqual(edl);
  expect(problems).toEqual([]);
});
