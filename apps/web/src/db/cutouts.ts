import type { CutoutPart, Stretch } from "@reelchemy/edl";
import { and, asc, eq, lte } from "drizzle-orm";
import type { Db } from "./client";
import type { Outcome } from "./projects";
import { cutouts, edlVersions, projects } from "./schema";

// Queries for a browser filter by the owner. Queries for the worker find a
// cutout only by its job ID, after its signature was checked. Keep it that way.

export type CutoutRow = typeof cutouts.$inferSelect;

/** The current edit and the video it is made from. */
export async function findCutoutSource(db: Db, userId: string, projectId: string) {
  const [found] = await db
    .select({ edl: edlVersions.edlJson, playbackKey: projects.playbackKey, mediaExpiresAt: projects.mediaExpiresAt })
    .from(projects)
    .innerJoin(edlVersions, and(eq(edlVersions.projectId, projects.id), eq(edlVersions.id, projects.currentEdlVersionId)))
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId), eq(projects.status, "ready")));
  return found ?? null;
}

export function listCutouts(db: Db, userId: string, projectId: string): Promise<CutoutRow[]> {
  return db
    .select()
    .from(cutouts)
    .where(and(eq(cutouts.projectId, projectId), eq(cutouts.userId, userId)))
    .orderBy(asc(cutouts.createdAt), asc(cutouts.id));
}

/** False if another one of this project is being made. */
export async function createCutout(
  db: Db,
  row: { id: string; userId: string; projectId: string; stretches: Stretch[]; deadline: Date },
): Promise<boolean> {
  const created = await db.insert(cutouts).values(row).onConflictDoNothing().returning({ id: cutouts.id });
  return created.length === 1;
}

/** Gives up what the worker never finished. */
export async function failOverdueCutouts(db: Db, projectId: string): Promise<void> {
  await db
    .update(cutouts)
    .set({ status: "failed", errorCode: "cutout_deadline" })
    .where(and(eq(cutouts.projectId, projectId), eq(cutouts.status, "processing"), lte(cutouts.deadline, new Date())));
}

export async function findCutoutJob(db: Db, jobId: string) {
  const [found] = await db
    .select({ projectId: cutouts.projectId, stretches: cutouts.stretches })
    .from(cutouts)
    .where(eq(cutouts.id, jobId));
  return found ?? null;
}

export type CutoutEnding = { errorCode: string } | { outputKey: string; parts: CutoutPart[] };

/** Ends a job once. Hearing the same ending again changes nothing. */
export async function finishCutout(db: Db, jobId: string, latencyMs: number, ending: CutoutEnding): Promise<Outcome> {
  const status = "errorCode" in ending ? "failed" : "ready";
  const values = "errorCode" in ending ? { errorCode: ending.errorCode } : { outputKey: ending.outputKey, parts: ending.parts };
  const ended = await db
    .update(cutouts)
    .set({ status, latencyMs, ...values })
    .where(and(eq(cutouts.id, jobId), eq(cutouts.status, "processing")))
    .returning({ id: cutouts.id });
  if (ended.length === 1) return "recorded";
  const [found] = await db.select().from(cutouts).where(eq(cutouts.id, jobId));
  const isSame = found?.status === status && ("errorCode" in ending ? found.errorCode === ending.errorCode : found.outputKey === ending.outputKey);
  return isSame ? "duplicate" : "stale";
}
