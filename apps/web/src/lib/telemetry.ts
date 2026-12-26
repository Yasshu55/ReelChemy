import type { Db } from "../db/client";
import { pipelineRuns } from "../db/schema";
import type { ModelRun } from "./llm/run";
import { allInput } from "./llm/types";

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

/**
 * Records one AI edit or plan with the totals of its calls, whether or not it
 * was saved. Never throws, because a saved edit must not be reported as failed.
 */
export async function recordModelRun(
  db: Db,
  about: Pick<PipelineRun, "userId" | "projectId" | "attemptId" | "promptVersion"> & {
    stage: "ai_patch" | "ai_plan";
  },
  llm: { name: string; model: string },
  { latencyMs, usage, schemaValidFirstPass, repairs }: ModelRun,
  errorCode: string | null,
): Promise<void> {
  try {
    await recordPipelineRun(db, {
      ...about,
      provider: llm.name,
      model: llm.model,
      latencyMs,
      inputTokens: allInput(usage),
      outputTokens: usage.outputTokens,
      thinkingTokens: usage.thinkingTokens,
      estimatedCostUsd: usage.reportedCostUsd?.toFixed(6) ?? null,
      schemaValidFirstPass,
      retryCount: repairs,
      errorCode,
      status: errorCode === null ? "success" : "error",
    });
  } catch {
    console.error("could not record an AI edit");
  }
}
