/// <reference lib="dom" />
// The see-through film of a drawn graphic in the editor's Player. Offline, with
// the real worker making the film.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { createFilm } from "../apps/web/src/db/assets.ts";
import type { WorkerEnv } from "../workers/media-worker/src/env.ts";
import type { StorageOptions } from "./fixtures/browser.ts";
import { db, env, open, position, read } from "./fixtures/editor.ts";
import { BAR, filmFor, sceneWith, withDrawing } from "./fixtures/graphic-film.ts";
import { DURATION_MS, idsOf } from "./fixtures/invoices.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";
import { findRenderBrowser, makeBundle } from "./fixtures/render-browser.ts";

test.describe.configure({ timeout: 240_000 });
let folder = "";
test.beforeAll(async () => {
  test.setTimeout(240_000);
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-graphics-"));
  await makeBundle();
});
test.afterAll(() => rm(folder, { recursive: true, force: true }));

/** A project whose first sentence shows a film that was made for it. */
async function withFilm(page: Page) {
  const storage: StorageOptions = { reads: [] };
  const project = await open(page, storage, { clip: "invoices" });
  const { current } = await read(page, project.id);
  const [assetId, jobId, words] = [randomUUID(), randomUUID(), idsOf(0)];
  const [firstWordId, lastWordId] = [words[0]!, words.at(-1)!];
  const edl = withDrawing(current!.edl, { assetId, firstWordId, lastWordId }, { sourceDurationMs: DURATION_MS, silences: [] });
  const film = await filmFor({ ...mediaTools, ...findRenderBrowser() } as unknown as WorkerEnv, edl, path.join(folder, jobId));
  const key = `derived/${project.id}/${jobId}/graphic.webm`;
  const put = await fetch(`https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/${key}`, { method: "PUT", headers: { "content-type": "video/webm" }, body: new Uint8Array(film.bytes) });
  expect(put.status).toBe(200);
  const element = edl.scenes![0]!.elements[0]!;
  const timing = element.kind === "generated" ? element.timing : "";
  expect(await createFilm(db, {
    id: assetId, userId: project.userId, projectId: project.id, jobId, description: "Two bars", key, bytes: film.bytes.length,
    width: film.width, height: film.height, durationMs: film.durationMs, timing,
  })).toBe(true);
  const patch = async (operations: object[]) => {
    const response = await page.request.post(`/api/projects/${project.id}/edl/manual`, {
      headers: { origin: env.APP_ORIGIN },
      data: { requestId: randomUUID(), expectedVersionId: (await read(page, project.id)).current!.versionId, patch: { summary: "Edit", operations } },
    });
    expect(response.status(), await response.text()).toBe(200);
    await page.reload();
    await expect(position(page)).toBeEnabled({ timeout: 30_000 });
  };
  await patch([{ op: "add_scene", scene: sceneWith(assetId, firstWordId, lastWordId, timing) }]);
  return { ...project, storage, film, assetId, patch, width: edl.meta.width };
}
const films = (page: Page) => page.locator('.__remotion-player video[src^="blob:"]');
const reads = ({ reads: all }: StorageOptions) => all!.filter((url) => url.includes("/graphic.webm"));

test("shows the page behind the film, at the right frame, and gives way when the words move", async ({ page }) => {
  const { id, problems, storage, film: { place }, assetId, patch, width } = await withFilm(page);
  await expect(page.getByText("One motion graphic in this video was drawn by AI.")).toBeVisible();
  expect((await read(page, id)).assets).toMatchObject([{ id: assetId, kind: "graphic", origin: "generated" }]);
  // Not among the pictures that the user can choose.
  await expect(page.getByRole("region", { name: "Images", exact: true }).getByRole("listitem")).toHaveCount(0);

  const player = page.locator(".__remotion-player");
  const pixels = async () => {
    const [shot, raw] = [path.join(folder, "shot.png"), path.join(folder, "shot.rgb")];
    await writeFile(shot, await player.screenshot());
    await ffmpeg(["-i", shot, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
    return { rgb: await readFile(raw), box: (await player.boundingBox())! };
  };
  const near = (a: readonly number[], b: readonly number[], far = 26) => a.every((value, i) => Math.abs(value - b[i]!) <= far);
  // Back and forth, since each jump begins at another key frame of the film.
  for (const frame of [14, 53, 20, 44, 32].map((at) => place.startFrame + at)) {
    await position(page).fill(String(frame));
    await expect(films(page)).toBeVisible();
    await expect(async () => {
      const { rgb, box } = await pixels();
      const [columns, scale] = [Math.round(box.width), box.width / width];
      const at = (left: number, top: number) => {
        const [x, y] = [Math.round((place.x + left * place.width) * scale), Math.round((place.y + top * place.height) * scale)];
        return [...rgb.subarray((y * columns + x) * 3, (y * columns + x) * 3 + 3)];
      };
      const seen = { solid: at(0.03, 0.1), half: at(0.5, 0.5), empty: at(0.03, 0.96) };
      expect(near(seen.empty, [250, 247, 241]), JSON.stringify(seen)).toBe(true);
      expect(near(seen.half, [252, 124, 121]), JSON.stringify(seen)).toBe(true);
      expect(near(seen.solid, [0, 0, 255]), JSON.stringify(seen)).toBe(true);
      const end = BAR(frame - place.startFrame, place.endFrame - place.startFrame);
      expect([near(at(end - 0.03, 0.1), [0, 0, 255]), near(at(Math.min(end + 0.03, 1.02), 0.1), [250, 247, 241])]).toEqual([true, true]);
    }).toPass({ timeout: 15_000 });
  }
  expect(reads(storage).length).toBeGreaterThan(0);

  // One word less, so the film no longer fits. The document keeps it.
  await patch([{ op: "toggle_words_deleted", wordIds: [idsOf(0)[1]!], deleted: true }]);
  await position(page).fill("30");
  await expect(player).toBeVisible();
  await expect(films(page)).toHaveCount(0);
  await expect(page.getByText(/drawn by AI/)).toHaveCount(0);
  await patch([{ op: "toggle_words_deleted", wordIds: [idsOf(0)[1]!], deleted: false }]);
  await position(page).fill("30");
  await expect(films(page)).toBeVisible();
  expect(problems).toEqual([]);
});

test("shows the usual graphic in Safari, which cannot play see-through films, and says so", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "vendor", { get: () => "Apple Computer, Inc." }));
  const { problems, storage } = await withFilm(page);
  await expect(page.getByText("This browser cannot play them, so you see a simpler graphic here.")).toBeVisible();
  await position(page).fill("30");
  await expect(page.locator(".__remotion-player")).toBeVisible();
  await expect(films(page)).toHaveCount(0);
  expect(reads(storage)).toEqual([]);
  expect(problems).toEqual([]);
});
