/// <reference lib="dom" />
// Opens and checks the real editor, offline.
import { expect, type Page } from "@playwright/test";
import { createDb } from "../../apps/web/src/db/client.ts";
import { parseWebEnv } from "../../apps/web/src/lib/env.ts";
import type { Project } from "../../apps/web/src/lib/project-client.ts";
import {
  buildSchedule,
  type EdlV1,
  mapOutputFrameToSourceFrame,
} from "../../packages/edl/src/index.ts";
import { routeStorage, type StorageOptions } from "./browser.ts";
import { seedProject, shownFrame, startSession } from "./project.ts";

/** False only in the cloud test, which uses the real services. */
const offline = process.env.E2E_OFFLINE === "1";
if (offline) await import("./offline-fetch.mjs");

export const env = parseWebEnv({ ...process.env, NODE_ENV: "test" });
export const db = createDb(env.DATABASE_URL);

export const position = (page: Page) => page.getByRole("slider", { name: "Position", exact: true });
export const frameOf = async (page: Page) => Number(await position(page).inputValue());

/** Opens a new project in the editor and collects anything that goes wrong. */
export async function open(
  page: Page,
  storage: StorageOptions = {},
  options: Parameters<typeof seedProject>[1] = {},
) {
  const project = await seedProject({ env, db }, options);
  const context = page.context();
  await startSession(context, { env, db }, project.userId);
  if (offline) await routeStorage(context, storage);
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

/** What the server has saved, which is the only truth. */
export async function read(page: Page, id: string): Promise<Project> {
  const response = await page.request.get(`/api/projects/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as Project;
}

/** Moves the playhead and waits until the picture is exactly the right one. */
export async function expectSeek(page: Page, edl: EdlV1, frame: number) {
  await position(page).fill(String(frame));
  await expectPicture(page, edl, frame);
}
export async function expectPicture(page: Page, edl: EdlV1, frame: number) {
  const expected = mapOutputFrameToSourceFrame(buildSchedule(edl.keepSegments), frame);
  await expect
    .poll(() => shownFrame(page), { message: `picture at frame ${frame}`, timeout: 10_000 })
    .toBe(expected);
}

export const exportPanel = (page: Page) => page.getByRole("region", { name: "Export" });

/** Clicks Download and saves the file. */
export async function downloadExport(page: Page, file: string): Promise<string> {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    exportPanel(page).getByRole("button", { name: "Download MP4" }).click(),
  ]);
  await download.saveAs(file);
  return download.suggestedFilename();
}

/** How many soundtracks the page holds in memory. */
export const liveSounds = (page: Page) =>
  page.evaluate(() => (window as unknown as { liveSounds: Set<string> }).liveSounds.size);
