import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { createUploadProject } from "../src/db/projects.ts";
import { pipelineRuns, users } from "../src/db/schema.ts";
import { recordPipelineRun } from "../src/lib/telemetry.ts";
import { createTestDb } from "./pglite.ts";

const { client, db } = await createTestDb();
afterAll(() => client.close());

it("keeps one result per stage and attempt, with unknown values as null", async () => {
  const userId = randomUUID();
  await db.insert(users).values({ id: userId, email: "a@telemetry.test" });
  const { id: projectId } = await createUploadProject(db, {
    userId,
    title: "t",
    extension: "mp4",
    expectedBytes: 1,
  });
  const run = {
    projectId,
    userId,
    stage: "ingest",
    attemptId: randomUUID(),
    provider: "deepgram",
    latencyMs: 12,
    status: "error",
    errorCode: "worker_unreachable",
  } as const;
  expect(await recordPipelineRun(db, run)).toBe(true);
  expect(await recordPipelineRun(db, { ...run, status: "success" })).toBe(false);
  expect(await recordPipelineRun(db, { ...run, stage: "render" })).toBe(true);
  const rows = await db.select().from(pipelineRuns);
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    status: "error",
    inputTokens: null,
    estimatedCostUsd: null,
    retryCount: 0,
  });
});
