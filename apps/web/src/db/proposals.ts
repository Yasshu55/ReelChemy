import type { Plan } from "@reelchemy/editorial";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { EdlPatchResponse, EdlV1 } from "@reelchemy/edl";
import type { Db } from "./client";
import { editProposals, projects } from "./schema";
import type { Change } from "./versions";

// Every query here filters by the owner. Keep it that way.

export type Proposal = typeof editProposals.$inferSelect;
interface Owned {
  id: string;
  userId: string;
  projectId: string;
}
const isOwned = ({ id, userId, projectId }: Owned) =>
  and(eq(editProposals.id, id), eq(editProposals.projectId, projectId), eq(editProposals.userId, userId));

const OpenSchema = z.object({ outcome: z.enum(["recorded", "duplicate", "open", "stale", "missing"]) });

/** See migrations/0006_proposals.sql for the outcomes here and below. */
export async function openProposal(
  db: Db,
  { id, userId, projectId, requestId, expectedVersionId }: Change & { id: string },
  { deadline, model, promptVersion }: { deadline: Date; model: string; promptVersion: string },
) {
  const { rows } = await db.execute(sql`
    select open_proposal(
      ${id}::uuid,
      ${userId}::uuid,
      ${projectId}::uuid,
      ${requestId}::uuid,
      ${expectedVersionId}::uuid,
      ${deadline.toISOString()}::timestamptz,
      ${model},
      ${promptVersion}
    ) as outcome`);
  return OpenSchema.parse(rows[0]).outcome;
}

/** Finds a proposal by its ID, or by the request that made it. */
export async function findProposal(
  db: Db,
  userId: string,
  projectId: string,
  by: { id: string } | { requestId: string },
) {
  const [found] = await db
    .select({ proposal: editProposals, headId: projects.currentEdlVersionId, silences: projects.silencesJson })
    .from(editProposals)
    .innerJoin(projects, eq(projects.id, editProposals.projectId))
    .where(
      and(
        eq(editProposals.projectId, projectId),
        eq(editProposals.userId, userId),
        "id" in by ? eq(editProposals.id, by.id) : eq(editProposals.requestId, by.requestId),
      ),
    );
  if (!found) return null;
  const { proposal, headId, silences } = found;
  return { ...proposal, isStale: proposal.baseVersionId !== headId, silences: silences ?? [] };
}

/** The one that waits for the user, or null. */
export async function findOpenProposal(db: Db, userId: string, projectId: string) {
  const [found] = await db
    .select({ id: editProposals.id, status: editProposals.status, revision: editProposals.revision })
    .from(editProposals)
    .where(
      and(
        eq(editProposals.projectId, projectId),
        eq(editProposals.userId, userId),
        inArray(editProposals.status, ["planning", "ready"]),
      ),
    );
  return found ?? null;
}

/** Ends the planning. False if it was over already, for example dismissed. */
export async function finishPlan(
  db: Db,
  owned: Owned,
  result: { plan: Plan } | { errorCode: string },
): Promise<boolean> {
  const changed = await db
    .update(editProposals)
    .set({
      ...("plan" in result
        ? { status: "ready" as const, planJson: result.plan }
        : { status: "failed" as const, errorCode: result.errorCode }),
      updatedAt: new Date(),
    })
    .where(and(isOwned(owned), eq(editProposals.status, "planning")))
    .returning({ id: editProposals.id });
  return changed.length === 1;
}

/** Saves a changed plan. False if another change came first. */
export async function savePlan(
  db: Db,
  owned: Owned,
  { requestId, expectedRevision, plan, groupId, change }: {
    requestId: string;
    expectedRevision: number;
    plan: Plan;
    groupId: string;
    change: string;
  },
): Promise<boolean> {
  const changes = JSON.stringify([{ groupId, change }]);
  const changed = await db
    .update(editProposals)
    .set({
      planJson: plan,
      revision: expectedRevision + 1,
      requestIds: sql`${editProposals.requestIds} || ${requestId}::uuid`,
      decisionsJson: sql`jsonb_set(${editProposals.decisionsJson}, '{changes}', ${editProposals.decisionsJson}->'changes' || ${changes}::jsonb)`,
      updatedAt: new Date(),
    })
    .where(
      and(isOwned(owned), eq(editProposals.status, "ready"), eq(editProposals.revision, expectedRevision)),
    )
    .returning({ id: editProposals.id });
  return changed.length === 1;
}

/** Leaves the video as it is. Also stops a plan that is still in the making. */
export async function dismissProposal(db: Db, owned: Owned): Promise<void> {
  await db
    .update(editProposals)
    .set({ status: "dismissed", updatedAt: new Date() })
    .where(and(isOwned(owned), inArray(editProposals.status, ["planning", "ready"])));
}

const ApproveSchema = z.object({
  outcome: z.enum(["recorded", "duplicate", "changed", "stale", "missing"]),
});

/** Saves the accepted ideas as one new version. All of it happens, or nothing. */
export async function approveProposal(
  db: Db,
  { id, userId, projectId, requestId, expectedVersionId }: Change & { id: string },
  { revision, accepted, patch, edl }: { revision: number; accepted: string[]; patch: EdlPatchResponse; edl: EdlV1 },
) {
  const { rows } = await db.execute(sql`
    select approve_proposal(
      ${id}::uuid,
      ${userId}::uuid,
      ${projectId}::uuid,
      ${requestId}::uuid,
      ${expectedVersionId}::uuid,
      ${revision}::integer,
      ${JSON.stringify(accepted)}::jsonb,
      ${JSON.stringify(patch)}::jsonb,
      ${JSON.stringify(edl)}::jsonb
    ) as outcome`);
  return ApproveSchema.parse(rows[0]).outcome;
}
