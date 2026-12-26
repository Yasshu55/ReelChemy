import type { Seen } from "@reelchemy/editorial";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import { projectAssets, projects } from "./schema";

// Queries for a browser filter by the owner. Queries for the worker find a
// picture only by its job ID, after its signature was checked. Keep it that way.

export type Asset = typeof projectAssets.$inferSelect;

export interface NewAsset {
  id: string;
  userId: string;
  projectId: string;
  requestId: string;
  description: string;
  contentType: "image/png" | "image/jpeg" | "audio/mpeg" | "audio/mp4" | "audio/wav";
  rawKey: string;
  bytes: number;
  /** The user said yes to having the right to use it. Music needs it. */
  rightsConfirmed: boolean;
}

const CreateSchema = z.object({ outcome: z.enum(["recorded", "duplicate", "full", "missing"]) });

/** See migrations/0005_assets.sql for the outcomes here and below. The limit is for files of this kind. */
export async function createAsset(db: Db, asset: NewAsset, limit: number) {
  const { rows } = await db.execute(sql`
    select create_asset(
      ${asset.id}::uuid,
      ${asset.userId}::uuid,
      ${asset.projectId}::uuid,
      ${asset.requestId}::uuid,
      ${asset.description},
      ${asset.contentType},
      ${asset.rawKey},
      ${asset.bytes}::integer,
      ${limit}::integer,
      ${asset.rightsConfirmed}
    ) as outcome`);
  return CreateSchema.parse(rows[0]).outcome;
}

/** Finds a picture by its ID, or by the request that made it. */
export async function findAsset(
  db: Db,
  userId: string,
  projectId: string,
  by: { id: string } | { requestId: string },
) {
  const [found] = await db
    .select({ asset: projectAssets, mediaExpiresAt: projects.mediaExpiresAt })
    .from(projectAssets)
    .innerJoin(projects, eq(projects.id, projectAssets.projectId))
    .where(
      and(
        eq(projectAssets.projectId, projectId),
        eq(projectAssets.userId, userId),
        "id" in by ? eq(projectAssets.id, by.id) : eq(projectAssets.requestId, by.requestId),
      ),
    );
  return found ? { ...found.asset, mediaExpiresAt: found.mediaExpiresAt } : null;
}

/** All that the user sees, and removed ones that a saved edit may still show. */
export function listAssets(db: Db, userId: string, projectId: string): Promise<Asset[]> {
  return db
    .select()
    .from(projectAssets)
    .where(
      and(
        eq(projectAssets.projectId, projectId),
        eq(projectAssets.userId, userId),
        or(isNull(projectAssets.hiddenAt), eq(projectAssets.status, "ready")),
      ),
    )
    .orderBy(asc(projectAssets.createdAt), asc(projectAssets.id));
}

/** The finished files among these IDs. Removed ones count too. */
export function findReadyAssets(db: Db, userId: string, projectId: string, ids: string[]) {
  if (ids.length === 0) return Promise.resolve([]);
  return db
    .select()
    .from(projectAssets)
    .where(
      and(
        eq(projectAssets.projectId, projectId),
        eq(projectAssets.userId, userId),
        eq(projectAssets.status, "ready"),
        isNotNull(projectAssets.normalizedKey),
        inArray(projectAssets.id, ids),
      ),
    );
}

/** False if another request has started it, so only one job runs. */
export async function claimAsset(
  db: Db,
  { userId, projectId, id }: { userId: string; projectId: string; id: string },
  { jobId, deadline, etag }: { jobId: string; deadline: Date; etag: string },
): Promise<boolean> {
  const claimed = await db
    .update(projectAssets)
    .set({
      status: "processing",
      jobId,
      deadline,
      rawEtag: etag,
      errorCode: null,
      attempts: sql`${projectAssets.attempts} + 1`,
    })
    .where(
      and(
        eq(projectAssets.id, id),
        eq(projectAssets.projectId, projectId),
        eq(projectAssets.userId, userId),
        isNull(projectAssets.hiddenAt),
        eq(projectAssets.origin, "upload"),
        inArray(projectAssets.status, ["uploading", "failed"]),
      ),
    )
    .returning({ id: projectAssets.id });
  return claimed.length === 1;
}

export async function isProcessing(db: Db, id: string): Promise<boolean> {
  const [found] = await db.select({ status: projectAssets.status }).from(projectAssets).where(eq(projectAssets.id, id));
  return found?.status === "processing";
}

/** The picture whose current attempt this is. The caller checked a signature. */
export async function findAssetAttempt(db: Db, jobId: string) {
  const [found] = await db
    .select({ projectId: projectAssets.projectId, contentType: projectAssets.contentType })
    .from(projectAssets)
    .where(eq(projectAssets.jobId, jobId));
  return found ?? null;
}

export interface NewStock {
  /** The scenes of a plan name it already. */
  id: string;
  userId: string;
  projectId: string;
  jobId: string;
  deadline: Date;
  description: string;
  contentType: Asset["contentType"];
  fileUrl: string;
  sourceUrl: string;
  credit: string;
}

/**
 * Notes a file from a library whose job is about to start. The caller knows
 * that the project is the user's, and the foreign key refuses any other. False
 * if it was noted before.
 */
export async function createStock(db: Db, { fileUrl, ...stock }: NewStock): Promise<boolean> {
  const created = await db
    .insert(projectAssets)
    .values({ ...stock, requestId: stock.id, origin: "stock", status: "processing", rawKey: fileUrl, expectedBytes: 0, attempts: 1 })
    .onConflictDoNothing()
    .returning({ id: projectAssets.id });
  return created.length === 1;
}

export interface NewFilm {
  /** The scene of the plan names it already. */
  id: string;
  userId: string;
  projectId: string;
  /** Of the job that drew it. */
  jobId: string;
  description: string;
  key: string;
  bytes: number;
  width: number;
  height: number;
  durationMs: number;
  /** What it fits, see generated.ts of the document. */
  timing: string;
}

/** Notes a film that the worker has stored. The foreign key refuses the project of another user. */
export async function createFilm(db: Db, { key, bytes, timing, ...film }: NewFilm): Promise<boolean> {
  const created = await db
    .insert(projectAssets)
    .values({ ...film, requestId: film.id, origin: "generated", contentType: "video/webm", status: "ready", rawKey: key, normalizedKey: key, expectedBytes: bytes, normalizedBytes: bytes, rawEtag: timing, attempts: 1 })
    .onConflictDoNothing()
    .returning({ id: projectAssets.id });
  return created.length === 1;
}

export async function saveSeen(db: Db, { userId, id }: { userId: string; id: string }, seen: Seen): Promise<void> {
  await db
    .update(projectAssets)
    .set({ seenJson: seen })
    .where(and(eq(projectAssets.id, id), eq(projectAssets.userId, userId)));
}

const FinishSchema = z.object({ outcome: z.enum(["recorded", "duplicate", "stale"]) });

export type AssetEnding =
  | { errorCode: string }
  | { normalizedKey: string; bytes: number; width: number | null; height: number | null; durationMs: number | null };

/** Ends an attempt and logs its one pipeline run. */
export async function finishAsset(db: Db, jobId: string, latencyMs: number, ending: AssetEnding) {
  const none = { errorCode: null, normalizedKey: null, bytes: null, width: null, height: null, durationMs: null };
  const { errorCode, normalizedKey, bytes, width, height, durationMs } = { ...none, ...ending };
  const { rows } = await db.execute(sql`
    select finish_asset(
      ${jobId}::uuid,
      ${latencyMs}::integer,
      ${errorCode}::text,
      ${normalizedKey}::text,
      ${bytes}::integer,
      ${width}::integer,
      ${height}::integer,
      ${durationMs}::integer
    ) as outcome`);
  return FinishSchema.parse(rows[0]).outcome;
}

const HideSchema = z.object({ outcome: z.enum(["recorded", "duplicate", "in_use", "missing"]) });

export async function hideAsset(db: Db, userId: string, projectId: string, id: string) {
  const { rows } = await db.execute(
    sql`select hide_asset(${userId}::uuid, ${projectId}::uuid, ${id}::uuid) as outcome`,
  );
  return HideSchema.parse(rows[0]).outcome;
}
