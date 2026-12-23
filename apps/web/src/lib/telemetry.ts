import type { Db } from "../db/client";
import { pipelineRuns } from "../db/schema";

/** Leave unknown token counts and costs out. They are stored as null. */
export type PipelineRun = Omit<
  typeof pipelineRuns.$inferInsert,
  "id" | "createdAt"
>;

/**
 * Records how one attempt ended, including a failed dispatch. The first result
 * for a stage and attempt wins. Returns false for a duplicate.
 */
export async function recordPipelineRun(
  db: Db,
  run: PipelineRun,
): Promise<boolean> {
  const inserted = await db
    .insert(pipelineRuns)
    .values(run)
    .onConflictDoNothing({
      target: [pipelineRuns.stage, pipelineRuns.attemptId],
    })
    .returning({ id: pipelineRuns.id });
  return inserted.length === 1;
}
