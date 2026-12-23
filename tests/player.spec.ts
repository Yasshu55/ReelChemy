/// <reference lib="dom" />
// Plays a numbered clip in the real editor. Runs offline and for free.
import { expect, type Page, test } from "@playwright/test";
import { createDb } from "../apps/web/src/db/client.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import {
  buildSchedule,
  type EdlV1,
  mapOutputFrameToSourceFrame,
} from "../packages/edl/src/index.ts";
import { routeStorage, type StorageOptions } from "./fixtures/browser.ts";
import "./fixtures/offline-fetch.mjs";
import { seedProject, shownFrame, startSession } from "./fixtures/project.ts";

const env = parseWebEnv({ ...process.env, NODE_ENV: "test" });
const db = createDb(env.DATABASE_URL);
test.describe.configure({ timeout: 90_000 });

const position = (page: Page) => page.getByRole("slider", { name: "Position" });
const frameOf = async (page: Page) => Number(await position(page).inputValue());

/** Opens a new project in the editor and collects anything that goes wrong. */
async function open(
  page: Page,
  storage: StorageOptions = {},
  options: Parameters<typeof seedProject>[1] = {},
) {
  const project = await seedProject({ env, db }, options);
  const context = page.context();
  await startSession(context, { env, db }, project.userId);
  await routeStorage(context, storage);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript(() => {
    const live = new Set<string>();
    Object.assign(window, { liveSounds: live });
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = (value) => {
      const url = createObjectURL.call(URL, value);
      if (value instanceof Blob && value.type === "audio/wav") live.add(url);
      return url;
    };
    URL.revokeObjectURL = (url) => {
      live.delete(url);
      revokeObjectURL.call(URL, url);
    };
  });
  await page.goto(`/editor/${project.id}`);
  return { ...project, problems };
}

/** Moves the playhead and waits until the picture is exactly the right one. */
async function expectSeek(page: Page, edl: EdlV1, frame: number) {
  await position(page).fill(String(frame));
  await expectPicture(page, edl, frame);
}
async function expectPicture(page: Page, edl: EdlV1, frame: number) {
  const expected = mapOutputFrameToSourceFrame(buildSchedule(edl.keepSegments), frame);
  await expect
    .poll(() => shownFrame(page), { message: `picture at frame ${frame}`, timeout: 10_000 })
    .toBe(expected);
}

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
  const live = () =>
    page.evaluate(() => (window as unknown as { liveSounds: Set<string> }).liveSounds.size);
  expect(await live()).toBe(1);
  await page.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Your projects" })).toBeVisible();
  expect(await live()).toBe(0);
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
