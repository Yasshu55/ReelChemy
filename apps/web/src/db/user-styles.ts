import { and, asc, count, desc, eq, gt, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { ownStyleId, type ReferenceMeasures, rowOfStyle, type Style, type StyleBeat } from "@reelchemy/edl";
import type { Db } from "./client";
import { projects, styleRules, userStyles } from "./schema";

// Private styles (SPEC.md §6.10). Queries for a browser filter by the owner.
// The worker's own report finds a row only by the job it was signed for.

export type UserStyle = typeof userStyles.$inferSelect;
/** Each keeps pictures for good. */
export const MAX_USER_STYLES = 20;
/** An upload that took longer was given up, and takes no room. */
const UPLOAD_MS = 3_600_000;

/** Null if the project is not the user's, "full" if there is no room. */
export async function createUserStyle(
  db: Db,
  row: { id: string; userId: string; projectId: string; rawKey: string; expectedBytes: number },
): Promise<UserStyle | null | "full"> {
  const [project] = await db.select({ id: projects.id }).from(projects).where(and(eq(projects.id, row.projectId), eq(projects.userId, row.userId)));
  if (!project) return null;
  const [found] = await db.select({ styles: count() }).from(userStyles).where(and(eq(userStyles.userId, row.userId), or(inArray(userStyles.status, ["processing", "ready"]), and(eq(userStyles.status, "uploading"), gt(userStyles.createdAt, new Date(Date.now() - UPLOAD_MS))))));
  if ((found?.styles ?? 0) >= MAX_USER_STYLES) return "full";
  const [created] = await db.insert(userStyles).values({ ...row, rightsConfirmedAt: new Date() }).returning();
  return created!;
}

export async function findUserStyle(db: Db, userId: string, id: string): Promise<UserStyle | null> {
  const [found] = await db.select().from(userStyles).where(and(eq(userStyles.id, id), eq(userStyles.userId, userId)));
  return found ?? null;
}

/** The newest first. Those that never arrived are left out. */
export const listUserStyles = (db: Db, userId: string): Promise<UserStyle[]> =>
  db.select().from(userStyles).where(and(eq(userStyles.userId, userId), ne(userStyles.status, "uploading"))).orderBy(desc(userStyles.createdAt));

/** Those that can be used, in the form of a folder. */
export async function readyStyles(db: Db, userId: string): Promise<Style[]> {
  const found = await db.select({ style: userStyles.styleJson }).from(userStyles).where(and(eq(userStyles.userId, userId), eq(userStyles.status, "ready"))).orderBy(asc(userStyles.createdAt));
  return found.flatMap(({ style }) => style ?? []);
}

/** The private style with this ID, if the user has it and it is ready. */
export async function findReadyStyle(db: Db, userId: string, styleId: string | undefined): Promise<UserStyle | null> {
  const id = rowOfStyle(styleId);
  const found = id && (await findUserStyle(db, userId, id));
  return found && found.status === "ready" ? found : null;
}

/** Gives the upload to the worker. False if it has begun already. */
export async function startUserStyle(db: Db, userId: string, id: string, job: { jobId: string; rawEtag: string; deadline: Date }): Promise<boolean> {
  const started = await db
    .update(userStyles)
    .set({ ...job, status: "processing" })
    .where(and(eq(userStyles.id, id), eq(userStyles.userId, userId), eq(userStyles.status, "uploading")))
    .returning({ id: userStyles.id });
  return started.length === 1;
}

/** Keeps what the worker measured, once. From here on a model has until the new deadline. */
export async function saveMeasures(db: Db, jobId: string, measuresJson: ReferenceMeasures, deadline: Date): Promise<UserStyle | null> {
  const [saved] = await db
    .update(userStyles)
    .set({ measuresJson, deadline })
    .where(and(eq(userStyles.jobId, jobId), eq(userStyles.status, "processing"), isNull(userStyles.measuresJson)))
    .returning();
  return saved ?? null;
}

export async function findStyleJob(db: Db, jobId: string): Promise<UserStyle | null> {
  const [found] = await db.select().from(userStyles).where(eq(userStyles.jobId, jobId));
  return found ?? null;
}

/** False if the style is gone or was given up. */
export async function finishUserStyle(
  db: Db,
  jobId: string,
  result: { errorCode: string } | { style: Style; guide: string; beats: StyleBeat[]; stillKeys: string[] },
): Promise<boolean> {
  const change = "errorCode" in result
    ? { status: "failed" as const, errorCode: result.errorCode }
    : { status: "ready" as const, name: result.style.name, styleJson: result.style, guide: result.guide, beatsJson: result.beats, stillKeys: result.stillKeys };
  const finished = await db
    .update(userStyles)
    .set({ ...change, deadline: null })
    .where(and(eq(userStyles.jobId, jobId), eq(userStyles.status, "processing")))
    .returning({ id: userStyles.id });
  return finished.length === 1;
}

/** Fails what ran out of time. Anyone reading the styles of this user may. */
export async function failOverdueStyles(db: Db, userId: string): Promise<void> {
  await db
    .update(userStyles)
    .set({ status: "failed", errorCode: "reference_deadline", deadline: null })
    .where(and(eq(userStyles.userId, userId), eq(userStyles.status, "processing"), lte(userStyles.deadline, new Date())));
}

/** Videos keep their own copy of the style. The rules that the user made for it go with it. */
export async function deleteUserStyle(db: Db, userId: string, id: string): Promise<boolean> {
  const deleted = await db.delete(userStyles).where(and(eq(userStyles.id, id), eq(userStyles.userId, userId))).returning({ id: userStyles.id });
  if (deleted.length !== 1) return false;
  await db.delete(styleRules).where(and(eq(styleRules.userId, userId), eq(styleRules.styleId, ownStyleId(id))));
  return true;
}
