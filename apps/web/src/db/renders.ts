import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import type { ExportChecks } from "../lib/render-checks";
import type { Outcome } from "./projects";
import { edlVersions, projects, renderJobs } from "./schema";

// Queries for a browser filter by the owner. Queries for the worker find a
// render only by its job ID, after its signature was checked. Keep it that way.

/** The files and the saved edit that an export of this version is made from. */
export async function findRenderSource(
  db: Db,
  userId: string,
  projectId: string,
  versionId: string,
) {
  const [found] = await db
    .select({
      edl: edlVersions.edlJson,
      playbackKey: projects.playbackKey,
      audioKey: projects.audioKey,
      mediaExpiresAt: projects.mediaExpiresAt,
    })
    .from(projects)
    .innerJoin(edlVersions, eq(edlVersions.projectId, projects.id))
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.userId, userId),
        eq(projects.status, "ready"),
        eq(edlVersions.id, versionId),
      ),
    );
  return found ?? null;
}

export interface NewRender {
  id: string;
  userId: string;
  projectId: string;
  versionId: string;
  requestId: string;
  deadline: Date;
}

/**
 * Creates the export unless this request already made one. The caller checked
 * the owner, and the foreign keys refuse a version of another project.
 */
export async function createRender(
  db: Db,
  { id, userId, projectId, versionId, requestId, deadline }: NewRender,
): Promise<boolean> {
  const created = await db
    .insert(renderJobs)
    .values({ id, userId, projectId, edlVersionId: versionId, requestId, deadline })
    .onConflictDoNothing({ target: [renderJobs.projectId, renderJobs.requestId] })
    .returning({ id: renderJobs.id });
  return created.length === 1;
}

/** Finds an export by its ID, or by the request that made it. */
export async function findRender(
  db: Db,
  userId: string,
  projectId: string,
  by: { id: string } | { requestId: string },
) {
  const [found] = await db
    .select({
      id: renderJobs.id,
      edlVersionId: renderJobs.edlVersionId,
      status: renderJobs.status,
      progressPct: renderJobs.progressPct,
      errorCode: renderJobs.errorMessage,
      deadline: renderJobs.deadline,
      createdAt: renderJobs.createdAt,
      completedAt: renderJobs.completedAt,
      outputVideoKey: renderJobs.outputVideoKey,
      checks: renderJobs.checks,
      title: projects.title,
    })
    .from(renderJobs)
    .innerJoin(projects, eq(projects.id, renderJobs.projectId))
    .where(
      and(
        eq(renderJobs.projectId, projectId),
        eq(renderJobs.userId, userId),
        "id" in by
          ? eq(renderJobs.id, by.id)
          : eq(renderJobs.requestId, by.requestId),
      ),
    );
  return found ?? null;
}

/** Moves the progress up, never down. False if the export is over. */
export async function advanceRender(
  db: Db,
  jobId: string,
  progressPct: number,
): Promise<boolean> {
  const moved = await db
    .update(renderJobs)
    .set({
      status: "rendering",
      progressPct: sql`greatest(${renderJobs.progressPct}, ${progressPct}::integer)`,
    })
    .where(
      and(
        eq(renderJobs.id, jobId),
        inArray(renderJobs.status, ["queued", "rendering"]),
      ),
    )
    .returning({ id: renderJobs.id });
  return moved.length === 1;
}

/** Keeps what the worker measured. An export that is over stays as it is. */
export async function saveChecks(db: Db, jobId: string, checks: ExportChecks): Promise<void> {
  await db
    .update(renderJobs)
    .set({ checks })
    .where(and(eq(renderJobs.id, jobId), inArray(renderJobs.status, ["queued", "rendering"])));
}

/** The project of an export. The caller checked a signature. */
export async function findRenderProject(
  db: Db,
  jobId: string,
): Promise<string | null> {
  const [found] = await db
    .select({ projectId: renderJobs.projectId })
    .from(renderJobs)
    .where(eq(renderJobs.id, jobId));
  return found?.projectId ?? null;
}

const OutcomeSchema = z.object({
  outcome: z.enum(["recorded", "duplicate", "stale"]),
});

export type RenderEnding =
  | { errorCode: string }
  | { outputKey: string; bytes: number };

/** Ends an export and logs its one pipeline run. See migrations/0004_render.sql. */
export async function finishRender(
  db: Db,
  jobId: string,
  latencyMs: number,
  ending: RenderEnding,
): Promise<Outcome> {
  const { errorCode, outputKey, bytes } = { errorCode: null, outputKey: null, bytes: null, ...ending };
  const { rows } = await db.execute(sql`
    select finish_render(
      ${jobId}::uuid,
      ${latencyMs}::integer,
      ${errorCode}::text,
      ${outputKey}::text,
      ${bytes}::bigint
    ) as outcome`);
  return OutcomeSchema.parse(rows[0]).outcome;
}
