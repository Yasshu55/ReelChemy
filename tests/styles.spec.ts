/// <reference lib="dom" />
// The choice of a style, in the real start box and editor. Offline.
import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { projects, userStyles } from "../apps/web/src/db/schema.ts";
import { STYLES } from "../apps/web/src/styles/index.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { readReferenceStyle } from "../packages/editorial/src/index.ts";
import { ownStyleId } from "../packages/edl/src/index.ts";
import { db, expectSeek, open, position, read } from "./fixtures/editor.ts";
import { clipFile } from "./fixtures/invoices.ts";
import { grayLine } from "./fixtures/numbered.ts";
import { frames, measures, styleAnswer } from "./fixtures/reference.ts";

test("a style changes the video in the editor, and can be taken back", async ({ page }) => {
  const { id, edl, problems } = await open(page);
  const controls = page.getByRole("region", { name: "Style and pauses" });
  const looks = controls.getByRole("group", { name: "Style", exact: true });
  // The first page of a test run is still being compiled.
  await expect(looks.getByRole("radio")).toHaveCount(STYLES.length, { timeout: 60_000 });
  await expect(looks.getByRole("radio", { name: "Paper" })).toBeChecked();
  for (const image of await looks.locator("img").all()) {
    await expect.poll(() => image.evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(360);
  }
  await expectSeek(page, edl, 10);

  await looks.getByRole("radio", { name: "Studio Cards" }).check({ force: true });
  await expect(page.getByRole("status").filter({ hasText: "Version 2 saved" })).toBeVisible();
  const changed = (await read(page, id)).current!.edl;
  const studio = STYLES.find(({ name }) => name === "Studio Cards")!;
  expect(changed.style).toEqual(studio);
  expect(changed.captionStyle.highlightColor).toBe(studio.captions.highlightColor);
  // The speaker is in a window now, so the sage background shows at the very edge.
  await position(page).fill("10");
  const corner = async () => {
    const player = (await page.locator(".__remotion-player").boundingBox())!;
    return grayLine(await page.screenshot({ clip: { x: Math.ceil(player.x) + 2, y: Math.round(player.y + player.height * 0.95), width: 9, height: 3 } }), 9)[4]!;
  };
  await expect.poll(corner).toBeGreaterThan(215);
  await expect.poll(corner).toBeLessThan(245);
  await page.screenshot({ path: test.info().outputPath("studio.png"), fullPage: true });

  await looks.getByRole("radio", { name: "Paper" }).check({ force: true });
  await expect(page.getByRole("status").filter({ hasText: "Version 3 saved" })).toBeVisible();
  expect((await read(page, id)).current!.edl).toEqual({ ...edl, captionStyle: { ...edl.captionStyle, ...paperCaptions }, style: STYLES[0] });
  await expectSeek(page, edl, 10);
  expect(problems).toEqual([]);
});
const { preset, textColor, highlightColor, uppercase } = STYLES[0]!.captions;
const paperCaptions = { preset, textColor, highlightColor, uppercase };

test("a private style can be chosen like any other, and a reference needs the right to use it", async ({ page }) => {
  const rowId = randomUUID();
  const made = readReferenceStyle(JSON.stringify(styleAnswer()), rowId, frames, measures, () => []);
  if (!made.ok) throw new Error(made.problems.join());
  const { style, guide, beats } = made.value;
  const { id, problems } = await open(page);
  const [{ userId }] = (await db.select({ userId: projects.userId }).from(projects).where(eq(projects.id, id))) as [{ userId: string }];
  await db.insert(userStyles).values({ id: rowId, userId, status: "ready", rightsConfirmedAt: new Date(), rawKey: `raw/${userId}/${rowId}.mp4`, expectedBytes: 9, name: style.name, styleJson: style, guide, beatsJson: beats });
  await page.reload();
  const inEditor = page.getByRole("region", { name: "Style and pauses" }).getByRole("radio", { name: "Night Ledger" });
  await inEditor.check({ force: true, timeout: 60_000 });
  await expect(page.getByRole("status").filter({ hasText: "Version 2 saved" })).toBeVisible();
  expect((await read(page, id)).current!.edl.style).toMatchObject({ id: ownStyleId(rowId), name: "Night Ledger" });
  await expect(inEditor).toBeChecked();

  await page.goto("/dashboard");
  const box = page.getByRole("region", { name: "Upload a video" });
  const own = box.getByRole("radio", { name: "Night Ledger" });
  await own.check({ force: true, timeout: 60_000 });
  await expect(box).toContainText("Dark page, one green accent, quick cuts.");
  const files = box.locator('input[type="file"]');
  const create = box.getByRole("button", { name: "Create video" });
  await files.first().setInputFiles(clipFile);
  await expect(create).toBeEnabled();
  await files.last().setInputFiles(clipFile);
  const reference = box.getByRole("group", { name: "Reference video" });
  await expect(reference).toContainText("Its speech is transcribed");
  await expect(create).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath("reference.png"), fullPage: true });
  await reference.getByRole("checkbox", { name: "I have the right to use this video as a reference." }).check();
  await expect(create).toBeEnabled();
  await reference.getByRole("button", { name: /^Remove/ }).click();
  await expect(reference).toHaveCount(0);

  await box.getByRole("button", { name: "Delete the style Night Ledger" }).click();
  await expect(own).toHaveCount(0);
  await expect(box.getByRole("radio", { name: "Paper" })).toBeChecked();
  expect(problems).toEqual([]);
});
