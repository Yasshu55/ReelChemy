/// <reference lib="dom" />
// Plays a numbered clip in the real editor. Runs offline and for free.
import { expect, type Page, test } from "@playwright/test";
import { buildSchedule, type EdlV1 } from "../packages/edl/src/index.ts";
import {
  db,
  env,
  expectPicture,
  expectSeek,
  frameOf,
  liveSounds,
  open,
  position,
} from "./fixtures/editor.ts";
import { seedProject, startSession } from "./fixtures/project.ts";

test.describe.configure({ timeout: 90_000 });

/**
 * Follows playback from the media elements themselves. Differences are in
 * frames, between what plays and where the playhead is.
 */
function watch(page: Page, edl: EdlV1, stopAt: number) {
  const { ranges } = buildSchedule(edl.keepSegments);
  return page.evaluate(
    async ({ ranges, stopAt }) => {
      const slider = document.querySelector<HTMLInputElement>('input[type="range"]')!;
      const visible = (element: Element) => {
        for (let el: Element | null = element; el; el = el.parentElement) {
          if (getComputedStyle(el).opacity === "0") return false;
        }
        return true;
      };
      const picture: number[] = [];
      const sound: number[] = [];
      let unmuted = 0;
      let soundtracks = 1;
      const deadline = performance.now() + 40_000;
      let frame = 0;
      while (frame < stopAt && performance.now() < deadline) {
        await new Promise(requestAnimationFrame);
        frame = slider.valueAsNumber;
        const videos = [...document.querySelectorAll("video")];
        unmuted += videos.filter((video) => !video.muted).length;
        const range = ranges.findLast((r) => frame >= r.outputStartFrame)!;
        const wanted = range.sourceStartFrame + frame - range.outputStartFrame;
        const video = videos.find(visible);
        if (video) picture.push(video.currentTime * 30 - wanted);
        const tracks = [...document.querySelectorAll("audio")].filter((a) => a.src.startsWith("blob:"));
        soundtracks = Math.max(soundtracks, tracks.length);
        if (tracks[0]) sound.push(tracks[0].currentTime * 30 - frame);
      }
      const spread = (values: number[]) => {
        const sorted = values.map(Math.abs).sort((a, b) => a - b);
        return {
          count: sorted.length,
          median: sorted[Math.floor(sorted.length / 2)] ?? Infinity,
          p95: sorted[Math.floor(sorted.length * 0.95)] ?? Infinity,
          max: sorted.at(-1) ?? Infinity,
        };
      };
      return { frame, unmuted, soundtracks, picture: spread(picture), sound: spread(sound) };
    },
    { ranges, stopAt },
  );
}

test("plays from a cold start on a slow network", async ({ page }) => {
  const { edl, problems } = await open(page, { latencyMs: 700 });
  await expect(page.getByRole("heading", { name: "Numbered clip" })).toBeVisible();
  await page.getByRole("button", { name: "Play" }).click();
  // Past two cuts.
  const seen = await watch(page, edl, 130);
  await page.getByRole("button", { name: "Pause" }).click();
  test.info().annotations.push({ type: "cold", description: JSON.stringify(seen) });
  expect(seen).toMatchObject({ unmuted: 0, soundtracks: 1 });
  expect(seen.picture.median).toBeLessThan(5);
  expect(seen.sound.median).toBeLessThan(5);
  const { frame } = seen;
  const stopped = await frameOf(page);
  expect(stopped).toBeGreaterThanOrEqual(frame);
  await expectPicture(page, edl, stopped);
  expect(problems).toEqual([]);
});

test("plays warm to the end in the right time", async ({ page }) => {
  const { edl, problems } = await open(page);
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  await expectSeek(page, edl, durationInFrames - 1); // loads the last part
  await expectSeek(page, edl, 0);
  const started = Date.now();
  await page.getByRole("button", { name: "Play" }).click();
  const seen = await watch(page, edl, durationInFrames - 2);
  const seconds = (Date.now() - started) / 1_000;
  test.info().annotations.push({ type: "warm", description: JSON.stringify({ seconds, ...seen }) });
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  expect(Math.abs(seconds - durationInFrames / 30)).toBeLessThan(1);
  expect(seen).toMatchObject({ unmuted: 0, soundtracks: 1 });
  expect(seen.picture.median).toBeLessThan(5);
  expect(seen.sound.median).toBeLessThan(5);
  expect(problems).toEqual([]);
});

test("shows the exact frame after every seek around a cut", async ({ page }) => {
  const { edl, problems } = await open(page, {}, {
    operations: [
      { op: "add_overlay", overlay: { text: "Big news", anchorWordId: "w_0002", durationMs: 2_000, position: "top", scale: 1 } },
      { op: "add_sfx", sfx: { type: "ding", anchorWordId: "w_0002", volume: 0.6 } },
    ],
  });
  const { ranges, durationInFrames } = buildSchedule(edl.keepSegments);
  expect(ranges.length).toBeGreaterThan(3);
  const around = ranges
    .flatMap(({ outputStartFrame: at }) => [at - 1, at, at + 1])
    .filter((frame) => frame >= 0);
  await expect(position(page)).toBeVisible();
  for (const frame of [...around, durationInFrames - 1, ...around.toReversed()]) {
    await expectSeek(page, edl, frame);
  }
  // Captions and titles are on top.
  await expectSeek(page, edl, 30);
  await expect(page.getByText("Big news")).toBeVisible();
  await expect(page.locator(".__remotion-player").getByText("word2")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("editor.png") });
  // The keyboard moves one frame at a time.
  await position(page).press("ArrowRight");
  await expectPicture(page, edl, 31);
  expect(problems).toEqual([]);
});

test("renews the session and the links without moving", async ({ page }) => {
  const reads: string[] = [];
  // The links end with the files, five minutes after they are due for renewal.
  const { edl, problems } = await open(page, { reads }, { expiresInMs: 5 * 60_000 + 15_000 });
  await expectSeek(page, edl, 100);
  const video = page.locator("video").first();
  const before = await video.getAttribute("src");
  await page.context().clearCookies({ name: "rc_access" });
  const refreshed = page.waitForResponse("**/api/auth/refresh", { timeout: 40_000 });
  expect((await refreshed).status()).toBe(204);
  await expect(video).not.toHaveAttribute("src", before ?? "", { timeout: 10_000 });
  await expectPicture(page, edl, 100);
  expect(await frameOf(page)).toBe(100);
  // The sound is the same file, so it is not read again.
  expect(reads.filter((url) => url.includes("audio.wav")).length).toBeLessThanOrEqual(2);
  await page.getByRole("button", { name: "Play" }).click();
  await expect.poll(() => frameOf(page)).toBeGreaterThan(110);
  expect(problems).toEqual([]);
});

test("recovers from a refused link, and says so when it cannot", async ({ page }) => {
  let refusals = 1;
  let broken = false;
  const { edl, problems } = await open(page, {
    refuse: ({ pathname }) =>
      pathname.endsWith("master.mp4") && (broken || refusals-- > 0),
  });
  await expectSeek(page, edl, 40);
  await expect(page.getByRole("alert").filter({ hasText: "video" })).toBeHidden();

  broken = true;
  await page.reload();
  const alert = page.getByRole("alert").filter({ hasText: "could not be loaded" });
  await expect(alert).toBeVisible({ timeout: 20_000 });
  broken = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toBeHidden();
  await expectSeek(page, edl, 60);
  expect(problems).toEqual([]);
});

test("keeps one soundtrack in memory, and none after leaving", async ({ page }) => {
  const { edl } = await open(page);
  await expectSeek(page, edl, 10);
  expect(await liveSounds(page)).toBe(1);
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible();
  expect(await liveSounds(page)).toBe(0);
  await expect(page.getByRole("link", { name: "Edit: Numbered clip" })).toBeVisible();
});

test("shows a stranger nothing", async ({ page }) => {
  const { id } = await open(page);
  const other = await seedProject({ env, db });
  await page.context().clearCookies();
  await startSession(page.context(), { env, db }, other.userId);
  await page.goto(`/editor/${id}`);
  await expect(page.getByRole("alert").filter({ hasText: "does not exist" })).toBeVisible();
  await page.context().clearCookies();
  await page.reload();
  await expect(page.getByRole("link", { name: "Sign in" })).toBeVisible();
});
