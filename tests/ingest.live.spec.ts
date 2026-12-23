/// <reference lib="dom" />
// Uploads one real clip through the browser for each speech provider, then
// checks what the owner and a stranger can see. It makes its own two users and
// deletes them, their projects and their files at the end.
//
// This uses paid speech credit. See docs/local.md before running it.
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";
import { eq, inArray } from "../apps/web/tests/drizzle.ts";
import { createDb } from "../apps/web/src/db/client.ts";
import {
  edlVersions,
  pipelineRuns,
  projects,
  rateLimits,
  users,
} from "../apps/web/src/db/schema.ts";
import { signAccessToken } from "../apps/web/src/lib/auth.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import type { ProjectView } from "../apps/web/src/lib/project-view.ts";
import { presign } from "../apps/web/src/lib/r2.ts";
import { expectedWords, requireClip } from "./fixtures/speech.mjs";

const offline = process.env.E2E_OFFLINE === "1";
if (offline) await import("./fixtures/offline-fetch.mjs");

const env = parseWebEnv({ ...process.env, NODE_ENV: "test" });
const db = createDb(env.DATABASE_URL);
const clip = requireClip();
for (const name of ["DEEPGRAM_API_KEY", "SARVAM_API_KEY"]) {
  if (!process.env[name]) throw new Error(`${name} is missing in .env.local`);
}

const [alice, bob] = [randomUUID(), randomUUID()];

/** Opens the dashboard as a signed-in user, without Google. */
async function signIn(
  context: BrowserContext,
  userId: string,
  waitUntil: "load" | "commit" = "load",
): Promise<Page> {
  const value = await signAccessToken(env, userId);
  await context.addCookies([
    { name: "rc_access", value, url: env.APP_ORIGIN, httpOnly: true, sameSite: "Lax" },
  ]);
  if (offline) {
    // The browser cannot load offline-fetch.mjs, so pass storage on from here.
    await context.route(/\.r2\.cloudflarestorage\.com\//, async (route) => {
      const request = route.request();
      const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "*" };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      const { range, "content-type": type = "" } = request.headers();
      const response = await fetch(request.url(), {
        method: request.method(),
        headers: { ...(range ? { range } : {}), ...(type ? { "content-type": type } : {}) },
        // Playwright does not expose the bytes of an uploaded file.
        ...(request.method() === "PUT" ? { body: await readFile(clip) } : {}),
      });
      await route.fulfill({
        status: response.status,
        headers: { ...Object.fromEntries(response.headers), ...cors },
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
  }
  const page = await context.newPage();
  await page.goto("/dashboard", { waitUntil });
  return page;
}

test.beforeAll(async () => {
  await db.insert(users).values(
    [alice, bob].map((id) => ({ id, email: `${id}@e2e.test` })),
  );
});

test.afterAll(async () => {
  const ids = [alice, bob];
  const owned = await db.select().from(projects).where(inArray(projects.userId, ids));
  for (const project of owned) {
    for (const key of [project.rawVideoKey, project.playbackKey, project.audioKey]) {
      if (!key) continue;
      const url = await presign(env, { method: "DELETE", key, expiresInSeconds: 60 });
      expect((await fetch(url, { method: "DELETE" })).status).toBe(204);
    }
  }
  await db.delete(pipelineRuns).where(inArray(pipelineRuns.userId, ids));
  await db.update(projects).set({ currentEdlVersionId: null }).where(inArray(projects.userId, ids));
  if (owned.length > 0) {
    await db.delete(edlVersions).where(inArray(edlVersions.projectId, owned.map(({ id }) => id)));
  }
  await db.delete(projects).where(inArray(projects.userId, ids));
  await db.delete(rateLimits).where(
    inArray(rateLimits.bucket, ids.flatMap((id) => [`upload:${id}`, `ingest:${id}`])),
  );
  await db.delete(users).where(inArray(users.id, ids));
});

/** Waits for the upload to end, and stops at once if it shows a problem. */
async function expectUploaded(page: Page) {
  const area = page.getByRole("region", { name: "Upload a video" });
  const outcome = area.getByRole("status").or(area.getByRole("alert"));
  await expect(outcome).toBeVisible({ timeout: 180_000 });
  await expect(outcome).toContainText("Processing has started.");
}

test("keeps a file that was chosen while the page was still loading", async ({ browser }) => {
  test.skip(!offline, "Needs no real service.");
  const context = await browser.newContext();
  // Holds the scripts back, so the file is chosen before React takes over.
  await context.route("**/_next/static/**/*.js*", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue();
  });
  const page = await signIn(context, alice, "commit");
  await page.locator('input[type="file"]').setInputFiles(clip);
  await expectUploaded(page);
  await context.close();
});

for (const choice of [
  { sttProvider: "deepgram", sttMode: "default" },
  { sttProvider: "sarvam", sttMode: "verbatim" },
] as const) {
  test(`${choice.sttProvider} turns an upload into a timed first edit`, async ({ browser }) => {
    const owner = await browser.newContext();
    const page = await signIn(owner, alice);
    const problems: string[] = [];
    page.on("pageerror", (error) => problems.push(error.message));
    // The dashboard has no control for the provider, so choose it here.
    await page.route("**/api/projects/*/ingest", (route) =>
      route.continue({ postData: JSON.stringify(choice) }),
    );

    await page.locator('input[type="file"]').setInputFiles(clip);
    await expectUploaded(page);
    const [newest] = await db
      .select()
      .from(projects)
      .where(eq(projects.userId, alice))
      .then((rows) => rows.toSorted((a, b) => +b.createdAt - +a.createdAt));
    const id = newest?.id ?? "";
    const entry = page.getByRole("listitem").first();
    await expect(entry.getByText("Processing…")).toBeVisible();
    await page.screenshot({ path: test.info().outputPath("processing.png") });
    // Waits for the dashboard itself to notice. A failure shows its message.
    await expect(entry.getByText("Processing…")).toBeHidden({ timeout: 10 * 60_000 });
    await page.screenshot({ path: test.info().outputPath("finished.png") });
    await expect(entry).toContainText("Ready");

    // Captions
    const response = await page.request.get(`/api/projects/${id}`);
    expect(response.status()).toBe(200);
    const view = (await response.json()) as ProjectView;
    const { edl } = view.current ?? {};
    const duration = view.durationMs ?? 0;
    expect(duration).toBeGreaterThan(30_000);
    expect(duration).toBeLessThanOrEqual(60_000);
    expect(view.versions).toHaveLength(1);
    const words = edl?.words ?? [];
    let from = 0;
    for (const spellings of expectedWords) {
      const at = words.findIndex(
        ({ text }, i) =>
          i >= from && spellings.includes(text.toLowerCase().replace(/[^a-z]/g, "")),
      );
      expect(at, `"${spellings[0]}" is in the captions`).toBeGreaterThanOrEqual(from);
      from = at + 1;
    }
    let end = 0;
    for (const word of words) {
      expect(word.startMs).toBeGreaterThanOrEqual(end);
      expect(word.endMs).toBeGreaterThan(word.startMs);
      end = word.endMs;
    }
    expect(end).toBeLessThanOrEqual(duration);
    // The goodbye comes last, so file-relative times reach the end of the clip.
    expect(end).toBeGreaterThan(duration * 0.7);
    const measured = words.filter((word) => word.timing === "measured");
    expect(measured.length / words.length).toBeGreaterThan(0.8);

    // Stored evidence, and one run for one job
    const [stored] = await db.select().from(projects).where(eq(projects.id, id));
    expect(stored).toMatchObject({ status: "ready", ...choice });
    expect(stored?.silencesJson?.length).toBeGreaterThan(3);
    expect(stored?.transcriptRawJson).toBeTruthy();
    expect(stored?.normalizedTranscriptJson?.words).toHaveLength(words.length);
    const runs = await db.select().from(pipelineRuns).where(eq(pipelineRuns.projectId, id));
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: "success",
      provider: choice.sttProvider,
      attemptId: stored?.ingestJobId,
    });

    // The browser can play the stored files.
    const played = await page.evaluate(async (media) => {
      const load = (tag: "video" | "audio", url: string) =>
        new Promise<number[]>((resolve, reject) => {
          const element = document.createElement(tag);
          element.crossOrigin = "anonymous";
          element.preload = "auto";
          element.oncanplay = () =>
            resolve([
              element.duration,
              element instanceof HTMLVideoElement ? element.videoHeight : 0,
            ]);
          element.onerror = () => reject(new Error(`cannot play ${tag}`));
          element.src = url;
        });
      return Promise.all([
        load("video", media.masterUrl),
        load("audio", media.audioUrl),
      ]);
    }, view.media!);
    for (const [seconds = 0] of played) {
      expect(Math.abs(seconds * 1000 - duration)).toBeLessThan(50);
    }
    expect(played[0]?.[1]).toBeGreaterThan(0);

    // Another account sees and changes nothing.
    const other = await browser.newContext();
    const stranger = await signIn(other, bob);
    await expect(stranger.getByText("No projects yet.")).toBeVisible();
    expect((await stranger.request.get(`/api/projects/${id}`)).status()).toBe(404);
    const start = await stranger.request.post(`/api/projects/${id}/ingest`, {
      headers: { origin: env.APP_ORIGIN },
      data: {},
    });
    expect(start.status()).toBe(404);

    expect(problems).toEqual([]);
    await Promise.all([owner.close(), other.close()]);
  });
}
