import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { Db } from "./client";
import { editRuns, projects } from "./schema";

// Queries for a browser filter by the owner. The worker's own requests find a
// run only by a project whose job they were signed for.

export type EditRun = typeof editRuns.$inferSelect;
export type RunChoice = Pick<EditRun, "mode" | "model" | "pace" | "format" | "style" | "footage" | "wish" | "tag" | "referenceStyleId">;
/** The steps in which the server has something to do. */
const ACTIVE = ["waiting", "style", "pictures", "storyboard", "planning", "clips", "graphics", "checking", "saving", "export"] as const;
/**
 * How long a run stays with a process that gives no sign of life. After it,
 * another process may go on. A process that lives renews it all the time, so
 * no step can outlive it.
 */
const LEASE_MS = 900_000;
export const LEASE_RENEWAL_MS = 60_000;

/**
 * Notes what the user asked for. It can be changed until the video has been
 * read. False if the project is not the user's or is further along.
 */
export async function saveRun(db: Db, { userId, projectId }: { userId: string; projectId: string }, choice: RunChoice): Promise<boolean> {
  const { rows } = await db.execute(sql`
    insert into edit_runs as r (id, project_id, user_id, mode, model, pace, format, style, footage, wish, tag, reference_style_id)
      select ${crypto.randomUUID()}::uuid, p.id, p.user_id, ${choice.mode}, ${choice.model}, ${choice.pace}, ${choice.format}, ${choice.style}, ${choice.footage}::boolean, ${choice.wish}, ${choice.tag}, ${choice.referenceStyleId}::uuid
        from projects p
        where p.id = ${projectId}::uuid and p.user_id = ${userId}::uuid and p.status in ('uploading', 'ingesting', 'failed')
      on conflict (project_id) do update
        set mode = excluded.mode, model = excluded.model, pace = excluded.pace, format = excluded.format, style = excluded.style, footage = excluded.footage,
            wish = excluded.wish, tag = excluded.tag, reference_style_id = excluded.reference_style_id, updated_at = now()
        where r.step = 'waiting' and r.lease_until is null
      returning r.id`);
  return rows.length === 1;
}

export async function findRun(db: Db, userId: string, projectId: string): Promise<EditRun | null> {
  const [found] = await db.select().from(editRuns).where(and(eq(editRuns.projectId, projectId), eq(editRuns.userId, userId)));
  return found ?? null;
}

/** For the worker's report, whose signature was checked. */
export async function findRunCut(db: Db, projectId: string): Promise<Pick<EditRun, "pace" | "format" | "style"> | null> {
  const [found] = await db.select({ pace: editRuns.pace, format: editRuns.format, style: editRuns.style }).from(editRuns).where(eq(editRuns.projectId, projectId));
  return found ?? null;
}

/** Whether a run could go on now, and nobody works on it. */
export const isIdle = ({ step, leaseUntil }: Pick<EditRun, "step" | "leaseUntil">) =>
  (ACTIVE as readonly string[]).includes(step) && (leaseUntil === null || leaseUntil.getTime() <= Date.now());

/** Takes over a run whose video is ready. Null if there is nothing to do. */
export async function claimRun(db: Db, projectId: string): Promise<EditRun | null> {
  const [claimed] = await db
    .update(editRuns)
    .set({ leaseUntil: new Date(Date.now() + LEASE_MS), attempts: sql`${editRuns.attempts} + 1`, updatedAt: new Date() })
    .where(
      and(
        eq(editRuns.projectId, projectId),
        inArray(editRuns.step, [...ACTIVE]),
        or(isNull(editRuns.leaseUntil), lt(editRuns.leaseUntil, new Date())),
        sql`exists (select 1 from ${projects} where ${projects.id} = ${editRuns.projectId} and ${projects.status} = 'ready')`,
      ),
    )
    .returning();
  return claimed ?? null;
}

/** Shows that the process that works on a run is still there. */
export async function keepRun(db: Db, { id, attempts }: Pick<EditRun, "id" | "attempts">): Promise<void> {
  await db
    .update(editRuns)
    .set({ leaseUntil: new Date(Date.now() + LEASE_MS) })
    .where(and(eq(editRuns.id, id), eq(editRuns.attempts, attempts), isNotNull(editRuns.leaseUntil)));
}

/** Notes how far a run is. False if another process has taken it over. */
export async function moveRun(
  db: Db,
  { id, attempts }: Pick<EditRun, "id" | "attempts">,
  change: Partial<Pick<EditRun, "step" | "note" | "checks" | "errorCode" | "proposalId" | "renderJobId">>,
): Promise<boolean> {
  const isOver = change.step === "failed" || change.step === "rendering";
  const moved = await db
    .update(editRuns)
    .set({ ...change, leaseUntil: isOver ? null : new Date(Date.now() + LEASE_MS), updatedAt: new Date() })
    .where(and(eq(editRuns.id, id), eq(editRuns.attempts, attempts)))
    .returning({ id: editRuns.id });
  return moved.length === 1;
}

/** Starts a run anew with a new ID, because every ID makes one plan and one export. */
export async function restartRun(db: Db, { id, userId }: Pick<EditRun, "id" | "userId">, step: "waiting" | "export"): Promise<boolean> {
  const restarted = await db
    .update(editRuns)
    .set({
      id: crypto.randomUUID(), step, note: null, ...(step === "waiting" ? { checks: null } : {}), errorCode: null, renderJobId: null, leaseUntil: null, updatedAt: new Date(),
      ...(step === "waiting" ? { proposalId: null } : {}),
    })
    .where(and(eq(editRuns.id, id), eq(editRuns.userId, userId), inArray(editRuns.step, ["failed", "rendering"])))
    .returning({ id: editRuns.id });
  return restarted.length === 1;
}
