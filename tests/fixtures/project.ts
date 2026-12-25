// A ready project in the stand-ins, without uploading or transcribing.
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { BrowserContext, Page } from "@playwright/test";
import { eq, inArray } from "../../apps/web/tests/drizzle.ts";
import type { Db } from "../../apps/web/src/db/client.ts";
import {
  cutouts,
  editProposals,
  editRuns,
  edlVersions,
  pipelineRuns,
  projectAssets,
  projects,
  rateLimits,
  refreshTokens,
  renderJobs,
  users,
} from "../../apps/web/src/db/schema.ts";
import type { WebEnv } from "../../apps/web/src/lib/env.ts";
import { mediaKeys, RETENTION_MS } from "../../apps/web/src/lib/ingest.ts";
import { presign } from "../../apps/web/src/lib/r2.ts";
import { createSession } from "../../apps/web/src/lib/refresh.ts";
import {
  applyPatch,
  compileInitialEdl,
  type EdlOperation,
} from "../../packages/edl/src/index.ts";
import { findPeople } from "../../workers/media-worker/src/faces/index.ts";
import { withJobDirectory } from "../../workers/media-worker/src/process.ts";
import { mediaTools } from "./media.ts";
import { ingestInvoices, words as invoiceWords } from "./invoices.ts";
import { makeNumberedMedia, readFrameNumber } from "./numbered.ts";

const SECONDS = 12;
/** Two long pauses and one "um". Together they give three cuts. */
export const silences = [
  { startMs: 3_000, endMs: 4_500 },
  { startMs: 7_000, endMs: 8_100 },
];
const isSilent = (ms: number) =>
  silences.some(({ startMs, endMs }) => ms < endMs && ms + 400 > startMs);
/** A word every half second, except in the pauses. */
export const words = Array.from({ length: SECONDS * 2 }, (_, i) => i * 500)
  .filter((startMs) => !isSilent(startMs))
  .map((startMs, i) => ({
    id: `w_${String(i + 1).padStart(4, "0")}`,
    text: startMs === 1_500 ? "um" : `word${i + 1}`,
    startMs,
    endMs: startMs + 400,
    confidence: 0.9,
    isFiller: startMs === 1_500,
    timing: "measured" as const,
  }));

let numbered: ReturnType<typeof makeNumberedMedia> | undefined;

async function numberedClip() {
  numbered ??= makeNumberedMedia(SECONDS);
  const { durationMs, master, audio } = await numbered;
  return { title: "Numbered clip", master, audio, words, analysis: { sourceDurationMs: durationMs, silences } };
}
let wide: ReturnType<typeof makeNumberedMedia> | undefined;
/** One person for two and a half seconds, then two of them. */
async function peopleClip() {
  wide ??= makeNumberedMedia(SECONDS, true);
  const { durationMs, master, audio } = await wide;
  const face = (x: number) => ({ x, y: 25, width: 12, height: 24 });
  return {
    title: "Two people", master, audio, words, analysis: { sourceDurationMs: durationMs, silences },
    shots: [{ startMs: 0, endMs: 2_500, faces: [face(19)] }, { startMs: 2_500, endMs: durationMs, faces: [face(14), face(70)] }],
  };
}
async function invoiceClip() {
  return { title: "Invoice clip", words: invoiceWords, ...(await ingestInvoices()) };
}

/** The same clip, with what ingest finds in the picture. */
async function speakerClip() {
  const clip = await invoiceClip();
  return withJobDirectory(async (directory) => {
    const masterFile = path.join(directory, "master.mp4");
    await writeFile(masterFile, clip.master);
    const { sourceDurationMs } = clip.analysis;
    const picture = { width: 1_080, height: 1_920 };
    const frames = Math.floor((sourceDurationMs * 30) / 1_000);
    const shots = await findPeople(mediaTools, { masterFile, frames, picture }, sourceDurationMs, { signal: new AbortController().signal });
    return { ...clip, seen: { picture, shots } };
  });
}

export async function seedProject(
  { env, db }: { env: WebEnv; db: Db },
  {
    operations = [] as EdlOperation[],
    expiresInMs = RETENTION_MS,
    /** A word whose time the speech provider did not give. */
    estimatedWordId = "",
    /** The invoice clip has a speaker and real speech, but no frame numbers. */
    clip = "numbered" as "numbered" | "invoices" | "people" | "speaker",
  } = {},
) {
  const speaker = clip === "speaker" ? await speakerClip() : null;
  const source = speaker ?? await (clip === "invoices" ? invoiceClip() : clip === "people" ? peopleClip() : numberedClip());
  const { title, master, audio, analysis } = source;
  const { sourceDurationMs: durationMs } = analysis;
  const [userId, id, jobId, versionId] = [1, 2, 3, 4].map(() => randomUUID()) as [
    string, string, string, string,
  ];
  const keys = mediaKeys(id, jobId);
  for (const [key, body, type] of [
    [keys.playbackKey, master, "video/mp4"],
    [keys.audioKey, audio, "audio/wav"],
  ] as const) {
    const url = await presign(env, { method: "PUT", key, expiresInSeconds: 60 });
    await fetch(url, { method: "PUT", headers: { "content-type": type }, body });
  }
  const spoken = source.words.map((word) =>
    word.id === estimatedWordId ? { ...word, timing: "interpolated" as const } : word,
  );
  const seen = clip === "people" ? { picture: { width: 1_920, height: 1_080 }, shots: (await peopleClip()).shots } : (speaker?.seen ?? {});
  let edl = compileInitialEdl(spoken, analysis, "tight", seen);
  if (operations.length > 0) {
    const patched = applyPatch(edl, { summary: "seed", operations }, analysis, "seed");
    if (!patched.ok) throw new Error(patched.error.message);
    edl = patched.edl;
  }
  await db.insert(users).values({ id: userId, email: `${userId}@e2e.test` });
  await db.insert(projects).values({
    id,
    userId,
    title,
    status: "ready",
    rawVideoKey: `raw/${userId}/${id}.mp4`,
    expectedBytes: 1,
    rawDurationMs: durationMs,
    ...keys,
    mediaExpiresAt: new Date(Date.now() + expiresInMs),
    ingestJobId: jobId,
    silencesJson: analysis.silences,
  });
  await db.insert(edlVersions).values({
    id: versionId,
    projectId: id,
    versionNumber: 1,
    requestId: jobId,
    source: "initial_auto",
    edlJson: edl,
  });
  await db.update(projects).set({ currentEdlVersionId: versionId }).where(eq(projects.id, id));
  return { id, userId, versionId, edl, analysis };
}

/** Deletes users that a live test made, with everything they own. */
export async function removeUsers({ env, db }: { env: WebEnv; db: Db }, ids: string[]) {
  if (ids.length === 0) return;
  const owned = await db.select().from(projects).where(inArray(projects.userId, ids));
  const assets = await db.select().from(projectAssets).where(inArray(projectAssets.userId, ids));
  const renders = await db.select().from(renderJobs).where(inArray(renderJobs.userId, ids));
  const outlines = await db.select().from(cutouts).where(inArray(cutouts.userId, ids));
  const keys = [
    ...owned.flatMap((project) => [project.rawVideoKey, project.playbackKey, project.audioKey]),
    ...assets.flatMap((asset) => [asset.rawKey, asset.normalizedKey]),
    ...renders.map((render) => render.outputVideoKey),
    ...outlines.map((outline) => outline.outputKey),
  ];
  const failed: string[] = [];
  for (const key of keys) {
    if (!key) continue;
    const url = await presign(env, { method: "DELETE", key, expiresInSeconds: 60 });
    const { status } = await fetch(url, { method: "DELETE" });
    if (status !== 204) failed.push(`${key}: ${status}`);
  }
  await db.delete(pipelineRuns).where(inArray(pipelineRuns.userId, ids));
  await db.delete(renderJobs).where(inArray(renderJobs.userId, ids));
  await db.delete(cutouts).where(inArray(cutouts.userId, ids));
  await db.delete(projectAssets).where(inArray(projectAssets.userId, ids));
  await db.delete(editRuns).where(inArray(editRuns.userId, ids));
  await db.delete(editProposals).where(inArray(editProposals.userId, ids));
  await db.update(projects).set({ currentEdlVersionId: null }).where(inArray(projects.userId, ids));
  if (owned.length > 0) {
    await db.delete(edlVersions).where(inArray(edlVersions.projectId, owned.map(({ id }) => id)));
  }
  await db.delete(projects).where(inArray(projects.userId, ids));
  await db.delete(rateLimits).where(
    inArray(rateLimits.bucket, ids.flatMap((id) => ["upload", "ingest", "prompt", "render", "asset", "asset-upload", "plan", "run", "cutout"].map((name) => `${name}:${id}`))),
  );
  await db.delete(refreshTokens).where(inArray(refreshTokens.userId, ids));
  await db.delete(users).where(inArray(users.id, ids));
  if (failed.length > 0) throw new Error(`files left in the bucket: ${failed.join(", ")}`);
}

/** A whole session, including the cookie that renews it. */
export async function startSession(
  context: BrowserContext,
  { env, db }: { env: WebEnv; db: Db },
  userId: string,
): Promise<void> {
  const cookies = await createSession({ env, db }, userId);
  await context.addCookies(
    cookies.map((cookie) => {
      const [pair = "", ...attributes] = cookie.split("; ");
      const at = pair.indexOf("=");
      const path = attributes.find((a) => a.startsWith("Path="))?.slice(5) ?? "/";
      const { hostname: domain } = new URL(env.APP_ORIGIN);
      return { name: pair.slice(0, at), value: pair.slice(at + 1), domain, path, httpOnly: true, sameSite: "Lax" as const };
    }),
  );
}

/** The source frame the preview shows, read from its pixels. */
export async function shownFrame(page: Page): Promise<number> {
  const box = await page.locator(".__remotion-player").boundingBox();
  if (!box) throw new Error("no player on the page");
  const width = Math.floor(box.width);
  // Above the captions and below the titles.
  const png = await page.screenshot({
    clip: { x: Math.ceil(box.x), y: Math.round(box.y + box.height * 0.32), width, height: 4 },
  });
  return readFrameNumber(png, width);
}

