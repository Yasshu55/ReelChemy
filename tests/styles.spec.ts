/// <reference lib="dom" />
// The choice of a style, in the real start box and editor. Offline.
import { expect, test } from "@playwright/test";
import { STYLES } from "../apps/web/src/styles/index.ts";
import { expectSeek, open, position, read } from "./fixtures/editor.ts";
import { grayLine } from "./fixtures/numbered.ts";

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
