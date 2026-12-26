import type { Db } from "../db/client";
import { pipelineRuns } from "../db/schema";
import type { ReasoningLevel } from "./llm/effort";
import { costOf } from "./llm/prices";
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
 * Records every call of one AI edit or plan in a row of its own, also those
 * that failed, because they can cost money too. The first row has the ID of the
 * trace. Why the result could not be used stands in the last row. Never throws,
 * because a saved edit must not be reported as failed.
 */
export async function recordModelRun(
  db: Db,
  { attemptId, ...about }: Pick<PipelineRun, "userId" | "projectId" | "attemptId" | "promptVersion" | "runId"> & {
    stage: "ai_patch" | "ai_plan";
  },
  llm: { name: string; model: string; effort: ReasoningLevel },
  { calls }: ModelRun,
  errorCode: string | null,
): Promise<void> {
  if (calls.length === 0) return;
  const rows = calls.map(({ step, startedAt, latencyMs, usage, images, retry, errorCode: ownCode }, index): typeof pipelineRuns.$inferInsert => {
    const code = ownCode ?? (index === calls.length - 1 ? errorCode : null);
    return {
      ...about,
      attemptId: index === 0 ? attemptId : crypto.randomUUID(),
      provider: llm.name,
      model: llm.model,
      effort: llm.effort,
      step,
      latencyMs,
      inputTokens: allInput(usage),
      uncachedInputTokens: usage.uncachedInputTokens,
      cacheWriteTokens: usage.cacheWriteTokens,
      cacheWriteHourTokens: usage.cacheWriteHourTokens,
      cacheReadTokens: usage.cacheReadTokens,
      outputTokens: usage.outputTokens,
      thinkingTokens: usage.thinkingTokens,
      images,
      estimatedCostUsd: costOf(llm.model, usage, startedAt)?.toFixed(6) ?? null,
      reportedCostUsd: usage.reportedCostUsd?.toFixed(6) ?? null,
      // Null if no whole answer arrived.
      schemaValidFirstPass: ownCode === null ? true : ownCode === "llm_bad_answer" ? false : null,
      retryCount: retry,
      errorCode: code,
      status: code === null ? "success" : "error",
      // When it ended. The rows are written later, all at once.
      createdAt: new Date(startedAt + latencyMs),
    };
  });
  try {
    await db.insert(pipelineRuns).values(rows).onConflictDoNothing({ target: [pipelineRuns.stage, pipelineRuns.attemptId] });
  } catch {
    console.error("could not record an AI edit");
  }
}

/** Records how long the worker took for a part that has no result of its own. Never throws. */
export async function recordWorkerTime(
  db: Db,
  run: Pick<PipelineRun, "userId" | "projectId" | "attemptId" | "provider" | "model" | "latencyMs" | "runId"> & { stage: "transcription" | "stills" | "keyframes" | "reference" | "graphic"; errorCode?: string | null },
): Promise<void> {
  try {
    await recordPipelineRun(db, { ...run, status: run.errorCode ? "error" : "success" });
  } catch {
    console.error("could not record the time of the worker");
  }
}
