/// <reference lib="dom" />
// Exports from the editor with the real worker, Remotion and FFmpeg, offline.
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { eq } from "../apps/web/tests/drizzle.ts";
import { pipelineRuns, renderJobs } from "../apps/web/src/db/schema.ts";
import { buildSchedule, type EdlV1, mapOutputFrameToSourceFrame } from "../packages/edl/src/index.ts";
import { db, open, read } from "./fixtures/editor.ts";
import type { StorageOptions } from "./fixtures/browser.ts";
import { readFrameNumbers } from "./fixtures/numbered.mjs";
import { makeBundle } from "./fixtures/render-browser.mjs";

test.describe.configure({ timeout: 180_000 });
test.beforeAll(async () => {
  test.setTimeout(120_000);
  await makeBundle();
});

const panel = (page: Page) => page.getByRole("region", { name: "Export" });
const press = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true }).click();
const history = (page: Page) => page.getByRole("region", { name: "History" }).getByRole("status");

/** Counts how often the page asks about its export. */
function countPolls(page: Page) {
  const polls = { count: 0 };
  page.on("request", (request) => {
    if (/\/render\/[\w-]+$/.test(request.url())) polls.count += 1;
  });
  return polls;
}

async function downloadFrames(page: Page): Promise<{ frames: number[]; name: string }> {
  const folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-export-"));
  try {
    const [download] = await Promise.all([page.waitForEvent("download"), press(page, "Download MP4")]);
    const file = path.join(folder, "export.mp4");
    await download.saveAs(file);
    return { frames: readFrameNumbers(file), name: download.suggestedFilename() };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
const expectedFrames = ({ keepSegments }: EdlV1) => {
  const schedule = buildSchedule(keepSegments);
  return Array.from({ length: schedule.durationInFrames }, (_, i) => mapOutputFrameToSourceFrame(schedule, i));
};

test("exports the version it was started with while editing goes on", async ({ page }) => {
  const storage: StorageOptions = { reads: [] };
  const { id, edl: original, problems } = await open(page, storage);
  const polls = countPolls(page);
  await press(page, "Export version 1");
  // The dev server compiles the route on its first use.
  await expect(panel(page).getByRole("status")).toContainText("Exporting version 1", { timeout: 30_000 });
  await expect(panel(page).getByRole("progressbar")).toBeVisible();

  // Cut the first word while it runs.
  const transcript = page.getByRole("region", { name: "Transcript" });
  await transcript.getByRole("button", { name: original.words[0]!.text, exact: true }).click();
  await page.getByRole("group", { name: "Selected words" }).getByRole("button", { name: /^Remove/ }).click();
  await expect(history(page)).toHaveText("Version 2 saved");
  const edited = (await read(page, id)).current!.edl;
  expect(edited.keepSegments).not.toEqual(original.keepSegments);
  await expect(panel(page).getByRole("button", { name: "Export version 2" })).toBeDisabled();

  // A reload does not lose it.
  await page.reload();
  await expect(panel(page).getByRole("status")).toContainText("Exporting version 1");
  await expect(panel(page).getByRole("status")).toHaveText(
    "Version 1 is ready. It does not have your newer changes.",
    { timeout: 120_000 },
  );
  await expect(panel(page).getByRole("progressbar")).toBeHidden();
  const { frames, name } = await downloadFrames(page);
  expect(name).toBe("Numbered clip.mp4");
  expect(frames).toEqual(expectedFrames(original));

  // It has stopped asking.
  const before = polls.count;
  await page.waitForTimeout(7_000);
  expect(polls.count).toBe(before);

  // An hour later the first link is dead. The next click gets a new one.
  const links = () => storage.reads!.filter((url) => url.includes("/export.mp4"));
  const [old] = links();
  storage.refuse = (url) => url.href === old;
  expect((await downloadFrames(page)).frames).toHaveLength(frames.length);
  expect(links()).toHaveLength(2);
  expect(links()[1]).not.toBe(old);

  // The new version can be exported now, and differs.
  await press(page, "Export version 2");
  await expect(panel(page).getByRole("status")).toHaveText("Version 2 is ready.", { timeout: 120_000 });
  await expect(panel(page).getByRole("button", { name: /^Export/ })).toHaveCount(0);
  expect((await downloadFrames(page)).frames).toEqual(expectedFrames(edited));

  const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id));
  expect(runs).toMatchObject([{ stage: "render", status: "success" }, { stage: "render", status: "success" }]);
  expect(problems).toEqual([]);
});

test("explains a failed export, stops asking, and tries again with a new one", async ({ page }) => {
  const { id } = await open(page);
  const polls = countPolls(page);
  await press(page, "Export version 1");
  await expect(panel(page).getByRole("progressbar")).toBeVisible({ timeout: 30_000 });
  // It runs out of time.
  await db.update(renderJobs).set({ deadline: new Date(0) }).where(eq(renderJobs.projectId, id));
  await expect(panel(page).getByRole("alert")).toHaveText("The export took too long. Please try again.");
  const before = polls.count;
  await page.waitForTimeout(7_000);
  expect(polls.count).toBe(before);
  await expect(panel(page).getByRole("button", { name: "Download MP4" })).toHaveCount(0);

  // One lost answer does not start two exports.
  let lost = 0;
  await page.route("**/render", async (route) => {
    if (lost > 0) return route.continue();
    lost += 1;
    await route.fetch();
    await route.abort("connectionreset");
  });
  await press(page, "Export version 1");
  await expect(panel(page).getByRole("alert")).toBeHidden();
  await expect(panel(page).getByRole("progressbar")).toBeVisible();
  expect(lost).toBe(1);
  expect(await db.select().from(renderJobs).where(eq(renderJobs.projectId, id))).toHaveLength(2);
  await expect(panel(page).getByRole("status")).toHaveText("Version 1 is ready.", { timeout: 120_000 });

  // The file is gone after seven days. The editor stays.
  await db.update(renderJobs).set({ completedAt: new Date(0) }).where(eq(renderJobs.projectId, id));
  await press(page, "Download MP4");
  await expect(panel(page).getByRole("alert")).toHaveText("This export was deleted after 7 days. Please export it again.");
  await expect(panel(page).getByRole("button", { name: "Export version 1" })).toBeEnabled();
});
