/// <reference lib="dom" />
// Two people in one video, in the real editor. Offline.
import { expect, type Page, test } from "@playwright/test";
import { buildSchedule, type EdlV1, mapOutputFrameToSourceFrame, mapSourceMsToOutputFrame } from "../packages/edl/src/index.ts";
import { planFilm } from "../packages/remotion/src/scenes/film.ts";
import { getShots } from "../packages/remotion/src/scenes/stage.ts";
import { open, position, read } from "./fixtures/editor.ts";
import { BARS, grayLine, readBits } from "./fixtures/numbered.ts";

/**
 * What each picture of the preview shows, read from its pixels. A close crop
 * has only some of the bars, so it gives their part of the source frame.
 */
async function shownFrames(page: Page, edl: EdlV1, frame: number, source: number): Promise<number[]> {
  const player = await page.locator(".__remotion-player").boundingBox();
  if (!player) throw new Error("no player on the page");
  const perPixel = edl.meta.width / player.width;
  const { window, takes } = planFilm(edl, getShots(edl)).takesAt(frame);
  const numbers: number[] = [];
  for (const { box, scale, x, size } of takes.filter(({ isBackdrop }) => !isBackdrop)) {
    const width = Math.floor(player.width);
    // Above the caption in every picture.
    const y = player.y + (window.y + box.y + box.height * 0.4) / perPixel;
    const line = grayLine(await page.screenshot({ clip: { x: Math.ceil(player.x), y: Math.round(y), width, height: 3 } }), width);
    const bits = new Map<number, number>();
    for (let bar = 0; bar < BARS * 2; bar += 1) {
      const inBox = ((bar + 0.5) / (BARS * 2)) * size.width * scale + x;
      if (inBox > 8 && inBox < box.width - 8) bits.set(bar % BARS, line[Math.round((window.x + box.x + inBox) / perPixel)] ?? 0);
    }
    const visible = readBits(new Map([...bits.keys()].map((bar) => [bar, 255])));
    const isEnough = bits.size === BARS || (takes.length === 1 && bits.size >= 5);
    const shown = readBits(bits);
    numbers.push(isEnough && shown === (source & visible) ? source : shown);
  }
  return numbers;
}

test("shows two whole people at the same instant, and whom the user chooses", async ({ page }) => {
  const { id, edl, problems } = await open(page, {}, { clip: "people" });
  const people = page.getByRole("region", { name: "People" });
  const choice = people.getByRole("combobox");
  await expect(choice).toHaveValue("all");

  const expectFrames = async (of: EdlV1, frame: number, count: number) => {
    await position(page).fill(String(frame));
    const source = mapOutputFrameToSourceFrame(buildSchedule(of.keepSegments), frame)!;
    await expect.poll(() => shownFrames(page, of, frame, source), { message: `pictures at frame ${frame}`, timeout: 15_000 }).toEqual(Array(count).fill(source));
  };
  const schedule = buildSchedule(edl.keepSegments);
  // The "um" before it is cut out. Then comes a pause, in the middle of the shot.
  const both = mapSourceMsToOutputFrame(schedule, edl.views![1]!.startMs)!;
  const pause = schedule.ranges.find(({ outputStartFrame }) => outputStartFrame > both)!.outputStartFrame;
  // One person, then both from the exact frame of the cut on, also after a pause was cut out, and backwards.
  for (const [frame, count] of [[both - 1, 1], [both, 2], [pause - 1, 2], [pause, 2], [pause + 40, 2], [both + 5, 2], [10, 1]] as const) {
    await expectFrames(edl, frame, count);
  }

  await people.getByRole("button", { name: /^Go to/ }).click();
  await expect(position(page)).toHaveValue(String(both));
  await choice.selectOption("Right person");
  await expect(page.getByRole("status").filter({ hasText: "Version 2 saved" })).toBeVisible();
  const right = (await read(page, id)).current!.edl;
  expect(right.views!.map(({ show }) => show)).toEqual(["all", 1]);
  await expectFrames(right, both + 5, 1);

  await people.getByRole("button", { name: "Whole picture everywhere" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Version 3 saved" })).toBeVisible();
  await expectFrames((await read(page, id)).current!.edl, both + 5, 1);

  // The same people in the other format, where both fit in one picture.
  await people.getByRole("button", { name: "Everybody everywhere" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Version 4 saved" })).toBeVisible();
  await page.getByRole("radio", { name: "Horizontal 16:9" }).check({ force: true });
  await expect(page.getByRole("status").filter({ hasText: "Version 5 saved" })).toBeVisible();
  const wide = (await read(page, id)).current!.edl;
  expect(wide.meta).toMatchObject({ width: 1_920, height: 1_080 });
  await expectFrames(wide, both + 5, 1);
  expect(problems).toEqual([]);
});
