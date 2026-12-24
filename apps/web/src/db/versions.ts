import type { Analysis, EdlPatchResponse, EdlV1 } from "@reelchemy/edl";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import { edlVersions, projects } from "./schema";

// Every query here filters by the owner. Keep it that way.

/** The version to edit, with the evidence its cuts are computed from. */
export async function findVersion(
  db: Db,
  userId: string,
  projectId: string,
  versionId: string,
): Promise<{
  edl: EdlV1;
  analysis: Analysis;
  mediaExpiresAt: Date | null;
  isCurrent: boolean;
} | null> {
  const [found] = await db
    .select({
      edl: edlVersions.edlJson,
      silences: projects.silencesJson,
      mediaExpiresAt: projects.mediaExpiresAt,
      currentId: projects.currentEdlVersionId,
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
  if (!found) return null;
  const { edl, silences, mediaExpiresAt, currentId } = found;
  const { sourceDurationMs } = edl.meta;
  return {
    edl,
    analysis: { sourceDurationMs, silences: silences ?? [] },
    mediaExpiresAt,
    isCurrent: currentId === versionId,
  };
}

/** The summary of the version that a request already made, or null. */
export async function findSummary(
  db: Db,
  userId: string,
  projectId: string,
  requestId: string,
): Promise<string | null> {
  const [found] = await db
    .select({ patch: edlVersions.patchJson })
    .from(projects)
    .innerJoin(edlVersions, eq(edlVersions.projectId, projects.id))
    .where(
      and(
        eq(projects.id, projectId),
        eq(projects.userId, userId),
        eq(edlVersions.requestId, requestId),
      ),
    );
  return found?.patch?.summary ?? null;
}

/** The version that a request made, or null. */
export async function findVersionId(db: Db, projectId: string, requestId: string): Promise<string | null> {
  const [found] = await db
    .select({ id: edlVersions.id })
    .from(edlVersions)
    .where(and(eq(edlVersions.projectId, projectId), eq(edlVersions.requestId, requestId)));
  return found?.id ?? null;
}

const OutcomeSchema = z.object({
  outcome: z.enum(["recorded", "duplicate", "stale", "empty", "missing"]),
});
/** See migrations/0003_versions.sql. */
export type ChangeOutcome = z.infer<typeof OutcomeSchema>["outcome"];

export interface Change {
  userId: string;
  projectId: string;
  requestId: string;
  expectedVersionId: string;
}

export interface NewVersion {
  source: "manual_ui" | "ai_prompt";
  patch: EdlPatchResponse;
  edl: EdlV1;
  promptText?: string;
  model?: string;
}

/** Saves an edit as the new current version, unless another came first. */
export async function appendVersion(
  db: Db,
  { userId, projectId, requestId, expectedVersionId }: Change,
  { source, patch, edl, promptText, model }: NewVersion,
): Promise<ChangeOutcome> {
  const { rows } = await db.execute(sql`
    select append_version(
      ${userId}::uuid,
      ${projectId}::uuid,
      ${requestId}::uuid,
      ${expectedVersionId}::uuid,
      ${source},
      ${JSON.stringify(patch)}::jsonb,
      ${JSON.stringify(edl)}::jsonb,
      ${promptText ?? null}::text,
      ${model ?? null}::text
    ) as outcome`);
  return OutcomeSchema.parse(rows[0]).outcome;
}

export async function moveVersion(
  db: Db,
  { userId, projectId, requestId, expectedVersionId }: Change,
  direction: "undo" | "redo",
): Promise<ChangeOutcome> {
  const { rows } = await db.execute(sql`
    select move_version(
      ${userId}::uuid,
      ${projectId}::uuid,
      ${requestId}::uuid,
      ${expectedVersionId}::uuid,
      ${direction}
    ) as outcome`);
  return OutcomeSchema.parse(rows[0]).outcome;
}

/** What the editor shows after any change: always the one saved truth. */
export async function readEditState(db: Db, userId: string, projectId: string) {
  const [head] = await db
    .select({
      versionId: edlVersions.id,
      versionNumber: edlVersions.versionNumber,
      edl: edlVersions.edlJson,
      parentVersionId: edlVersions.parentVersionId,
      redoIds: projects.redoIds,
    })
    .from(projects)
    .innerJoin(
      edlVersions,
      and(
        eq(edlVersions.projectId, projects.id),
        eq(edlVersions.id, projects.currentEdlVersionId),
      ),
    )
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)));
  if (!head) return null;
  const { versionId, versionNumber, edl, parentVersionId, redoIds } = head;
  return {
    current: { versionId, versionNumber, edl },
    canUndo: parentVersionId !== null,
    canRedo: redoIds.length > 0,
  };
}
export type EditState = NonNullable<Awaited<ReturnType<typeof readEditState>>>;
