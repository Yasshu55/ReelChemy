/// <reference lib="dom" />
// Adds music in the editor, plays it under the video, and chooses how a scene
// begins. Offline, with the real worker and FFmpeg.
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import type { StorageOptions } from "./fixtures/browser.ts";
import { env, open, position, read } from "./fixtures/editor.ts";
import { idsOf } from "./fixtures/invoices.ts";
import { ffmpeg } from "./fixtures/media.ts";

test.describe.configure({ timeout: 90_000 });

let folder = "";
let song = "";
test.beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-music-"));
  song = path.join(folder, "My song.mp3");
  await ffmpeg(["-f", "lavfi", "-i", "sine=440:d=3", "-c:a", "libmp3lame", song]);
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

const panel = (page: Page) => page.getByRole("region", { name: "Music", exact: true });
const saved = async (page: Page, id: string) => (await read(page, id)).current!.edl;
const undo = (page: Page) => page.getByRole("region", { name: "History" }).getByRole("button", { name: "Undo" });

test("adds a piece only with the user's word, plays it, changes it and takes it out", async ({ page }) => {
  const storage: StorageOptions = { upload: song, reads: [] };
  const { id, problems } = await open(page, storage, { clip: "invoices" });
  const add = panel(page).getByRole("button", { name: "Add music" });
  await panel(page).getByLabel("Music file").setInputFiles(song);
  await expect(add).toBeDisabled();
  await panel(page).getByRole("checkbox", { name: /have the right to use it/ }).check();
  await add.click();
  const use = panel(page).getByRole("button", { name: "Use in the video" });
  await expect(use).toBeVisible({ timeout: 40_000 });
  expect((await saved(page, id)).music).toBeUndefined();

  await use.click();
  await expect(panel(page)).toContainText("In the video: My song.mp3");
  const [asset] = (await read(page, id)).assets;
  expect(asset).toMatchObject({ kind: "music", status: "ready" });
  await expect.poll(async () => (await saved(page, id)).music).toEqual({ assetId: asset!.id, volume: 0.6, duck: 0.7 });

  // The player has it in memory, next to the speech.
  await expect.poll(() => page.locator("audio").evaluateAll((all) => all.filter((one) => (one as HTMLAudioElement).src.startsWith("blob:")).length)).toBe(2);
  expect(storage.reads!.filter((url) => url.includes("/music.m4a"))).toHaveLength(1);
  const before = Number(await position(page).inputValue());
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect.poll(async () => Number(await position(page).inputValue())).toBeGreaterThan(before + 20);
  await page.getByRole("button", { name: "Pause", exact: true }).click();

  await panel(page).getByRole("slider", { name: "Music volume" }).fill("30");
  await panel(page).getByRole("slider", { name: "Quieter while you speak" }).fill("50");
  await expect.poll(async () => (await saved(page, id)).music).toEqual({ assetId: asset!.id, volume: 0.3, duck: 0.5 });

  await panel(page).getByRole("button", { name: "Take music out" }).click();
  await expect.poll(async () => (await saved(page, id)).music).toBeUndefined();
  await undo(page).click();
  await expect(panel(page)).toContainText("In the video: My song.mp3");
  await panel(page).getByRole("button", { name: "Take music out" }).click();
  await panel(page).getByRole("button", { name: "Remove My song.mp3" }).click();
  await expect(panel(page).getByLabel("Music file")).toBeVisible();
  // Each file needs its own yes.
  await expect(panel(page).getByRole("checkbox")).not.toBeChecked();
  expect(problems).toEqual([]);
});

test("says what is wrong with a file", async ({ page }) => {
  const fake = path.join(folder, "fake.mp3");
  await writeFile(fake, "not music at all");
  const other = path.join(folder, "song.ogg");
  await writeFile(other, "x");
  const { problems } = await open(page, { upload: fake }, { clip: "invoices" });
  await panel(page).getByLabel("Music file").setInputFiles(other);
  await expect(panel(page).getByRole("alert")).toContainText("MP3, M4A or WAV");
  await panel(page).getByLabel("Music file").setInputFiles(fake);
  await panel(page).getByRole("checkbox").check();
  await panel(page).getByRole("button", { name: "Add music" }).click();
  await expect(panel(page)).toContainText("not MP3, M4A or WAV music", { timeout: 40_000 });
  await expect(panel(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test("chooses how a scene begins", async ({ page }) => {
  const { id, problems } = await open(page, {}, { clip: "invoices" });
  await expect(page.getByRole("region", { name: "Transitions" })).toHaveCount(0);
  const words = idsOf(3);
  const response = await page.request.post(`/api/projects/${id}/edl/manual`, {
    headers: { origin: env.APP_ORIGIN },
    data: {
      requestId: randomUUID(),
      expectedVersionId: (await read(page, id)).current!.versionId,
      patch: { summary: "A scene", operations: [{ op: "add_scene", scene: {
        firstWordId: words[0], lastWordId: words.at(-1), purpose: "Show the paperwork", layout: "split", framing: { move: "hold", wordId: null },
        heading: null, reveals: [], returnsTo: null, elements: [{ kind: "paper_stack", version: 1 }],
      } }] },
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  await page.reload();
  const choice = page.getByRole("region", { name: "Transitions" }).getByRole("combobox");
  await expect(choice).toHaveValue("usual");
  await choice.selectOption({ label: "Slide" });
  await expect.poll(async () => (await saved(page, id)).scenes![0]!.transition).toBe("slide");
  await choice.selectOption({ label: "Usual move" });
  await expect.poll(async () => "transition" in (await saved(page, id)).scenes![0]!).toBe(false);
  expect(problems).toEqual([]);
});
