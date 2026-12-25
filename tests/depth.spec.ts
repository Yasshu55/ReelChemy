/// <reference lib="dom" />
// Giant words behind the speaker, in the real editor with the real worker. Offline.
import { expect, type Page, test } from "@playwright/test";
import type { EdlOperation } from "../packages/edl/src/index.ts";
import { getShots } from "../packages/remotion/src/scenes/stage.ts";
import { open, position, read } from "./fixtures/editor.ts";
import { idsOf } from "./fixtures/invoices.ts";
import { grayLine } from "./fixtures/numbered.ts";

/** The brightest spot of some lines of the player, between two heights in parts of it. */
async function brightest(page: Page, from: number, to: number): Promise<number> {
  const player = (await page.locator(".__remotion-player").boundingBox())!;
  const width = Math.floor(player.width);
  let most = 0;
  for (let at = from; at < to; at += 0.012) {
    const clip = { x: Math.ceil(player.x), y: Math.round(player.y + player.height * at), width, height: 3 };
    most = Math.max(most, ...grayLine(await page.screenshot({ clip }), width));
  }
  return most;
}

test("puts the words behind the head once the speaker is cut out", async ({ page }) => {
  const [firstWordId, , , giant, lastWordId] = idsOf(6) as [string, string, string, string, string];
  const scene: EdlOperation = {
    op: "add_scene",
    scene: {
      firstWordId, lastWordId, purpose: "x", layout: "speaker", framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null,
      elements: [{ kind: "giant", version: 1, wordIds: [giant] }],
    },
  };
  // Later answers wait here, so that the time before the outline can be seen.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let isHeld = false;
  await page.route("**/api/projects/*/cutouts", async (route) => {
    if (isHeld) await held;
    await route.continue();
  });
  const { id, edl, problems } = await open(page, {}, { clip: "speaker", operations: [scene] });
  const waiting = page.getByRole("status").filter({ hasText: "Cutting out the speaker" });
  await expect(waiting).toBeVisible({ timeout: 60_000 });
  isHeld = true;

  // Above the head there is only the wall as long as the word is in front.
  const { endFrame } = getShots(edl).find((shot) => shot.scene)!;
  await position(page).fill(String(endFrame - 12));
  await expect.poll(() => brightest(page, 0.06, 0.2)).toBeGreaterThan(30);
  expect(await brightest(page, 0.06, 0.2)).toBeLessThan(235);

  release();
  await expect(waiting).toBeHidden({ timeout: 90_000 });
  await expect.poll(() => brightest(page, 0.06, 0.2), { timeout: 20_000 }).toBeGreaterThan(245);
  await page.screenshot({ path: test.info().outputPath("behind.png") });
  expect((await read(page, id)).current!.edl).toEqual(edl);
  expect(problems).toEqual([]);
});
