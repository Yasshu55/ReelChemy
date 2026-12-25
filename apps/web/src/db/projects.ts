import type { Analysis, EdlV1, Transcript } from "@reelchemy/edl";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./client";
import { editRuns, edlVersions, projects, renderJobs } from "./schema";

// Queries for a browser filter by the owner. Queries for the worker find a
// project only by its current attempt. Keep it that way.

export type SttChoice = Pick<
  typeof projects.$inferSelect,
  "sttProvider" | "sttMode"
>;

interface NewUpload {
  userId: string;
  title: string;
  extension: string;
  expectedBytes: number;
  /** Without one, the default of the table. */
  sttProvider?: (typeof projects.$inferSelect)["sttProvider"] | undefined;
}

export async function createUploadProject(
  db: Db,
  { userId, title, extension, expectedBytes, sttProvider }: NewUpload,
): Promise<{ id: string; rawVideoKey: string }> {
  const id = crypto.randomUUID();
  const rawVideoKey = `raw/${userId}/${id}.${extension}`;
  await db
    .insert(projects)
    .values({ id, userId, title, rawVideoKey, expectedBytes, ...(sttProvider ? { sttProvider } : {}) });
  return { id, rawVideoKey };
}

/** Finds a project that is still waiting for its file. */
export async function findUploadProject(db: Db, userId: string, id: string) {
  const [project] = await db
    .select({
      id: projects.id,
      rawVideoKey: projects.rawVideoKey,
      expectedBytes: projects.expectedBytes,
    })
    .from(projects)
    .where(
      and(
        eq(projects.id, id),
        eq(projects.userId, userId),
        eq(projects.status, "uploading"),
      ),
    );
  return project ?? null;
}

export function listProjects(db: Db, userId: string) {
  return db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      errorCode: projects.errorMessage,
      createdAt: projects.createdAt,
      /** It was started in the box on the dashboard. */
      hasRun: sql<boolean>`${editRuns.id} is not null`.mapWith(Boolean),
    })
    .from(projects)
    .leftJoin(editRuns, eq(editRuns.projectId, projects.id))
    .where(eq(projects.userId, userId))
    .orderBy(desc(projects.createdAt))
    .limit(50);
}

/** Everything the server needs to start or show a project. Not for browsers. */
export async function findProject(db: Db, userId: string, id: string) {
  const [project] = await db
    .select({
      id: projects.id,
      title: projects.title,
      status: projects.status,
      errorCode: projects.errorMessage,
      createdAt: projects.createdAt,
      rawVideoKey: projects.rawVideoKey,
      expectedBytes: projects.expectedBytes,
      durationMs: projects.rawDurationMs,
      playbackKey: projects.playbackKey,
      audioKey: projects.audioKey,
      mediaExpiresAt: projects.mediaExpiresAt,
      ingestJobId: projects.ingestJobId,
      ingestDeadline: projects.ingestDeadline,
      sttProvider: projects.sttProvider,
      sttMode: projects.sttMode,
      currentEdlVersionId: projects.currentEdlVersionId,
    })
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.userId, userId)));
  return project ?? null;
}

interface NewAttempt extends SttChoice {
  jobId: string;
  deadline: Date;
  etag: string;
  bytes: number;
  mediaExpiresAt: Date;
}

/**
 * Puts the project on a new attempt. Returns null if it is already being
 * processed or is ready, so of two parallel requests only one starts a job.
 */
export async function startAttempt(
  db: Db,
  userId: string,
  id: string,
  attempt: NewAttempt,
): Promise<{ providerJobId: string | null } | null> {
  const { jobId, deadline, etag, bytes, mediaExpiresAt } = attempt;
  const { sttProvider, sttMode } = attempt;
  const [started] = await db
    .update(projects)
    .set({
      status: "ingesting",
      errorMessage: null,
      ingestJobId: jobId,
      ingestDeadline: deadline,
      rawEtag: etag,
      rawSizeBytes: bytes,
      mediaExpiresAt,
      sttProvider,
      sttMode,
      // A paid provider job is continued only for the same file and settings,
      // and only if its result was not the problem.
      providerJobId: sql`case
        when ${projects.rawEtag} = ${etag}
          and ${projects.sttProvider} = ${sttProvider}
          and ${projects.sttMode} = ${sttMode}
          and ${projects.errorMessage} not in ('stt_invalid_response', 'stt_bad_timing')
        then ${projects.providerJobId} end`,
    })
    .where(
      and(
        eq(projects.id, id),
        eq(projects.userId, userId),
        inArray(projects.status, ["uploading", "failed"]),
      ),
    )
    .returning({ providerJobId: projects.providerJobId });
  return started ?? null;
}

/** The project whose current attempt this is. The caller checked a signature. */
export async function findAttempt(db: Db, jobId: string) {
  const [project] = await db
    .select({ id: projects.id, userId: projects.userId, sttProvider: projects.sttProvider })
    .from(projects)
    .where(eq(projects.ingestJobId, jobId));
  return project ?? null;
}

/** Returns false unless the attempt is still running. */
export async function saveProviderJob(
  db: Db,
  jobId: string,
  providerJobId: string,
): Promise<boolean> {
  const saved = await db
    .update(projects)
    .set({ providerJobId })
    .where(
      and(eq(projects.ingestJobId, jobId), eq(projects.status, "ingesting")),
    )
    .returning({ id: projects.id });
  return saved.length === 1;
}

const OutcomeSchema = z.object({
  outcome: z.enum(["recorded", "duplicate", "stale"]),
});
/** See migrations/0002_ingest.sql. */
export type Outcome = z.infer<typeof OutcomeSchema>["outcome"];

/** Ends an attempt and logs its one pipeline run. */
export async function failAttempt(
  db: Db,
  jobId: string,
  errorCode: string,
  latencyMs: number,
): Promise<Outcome> {
  const { rows } = await db.execute(
    sql`select fail_ingest(${jobId}::uuid, ${errorCode}, ${latencyMs}::integer) as outcome`,
  );
  return OutcomeSchema.parse(rows[0]).outcome;
}

export interface FinishedAttempt {
  latencyMs: number;
  playbackKey: string;
  audioKey: string;
  analysis: Analysis;
  transcript: Transcript;
  transcriptRaw: unknown;
  edl: EdlV1;
}

/** Stores the results, version 1 and the pipeline run together. */
export async function completeAttempt(
  db: Db,
  jobId: string,
  result: FinishedAttempt,
): Promise<Outcome> {
  const { analysis, transcript } = result;
  const json = (value: unknown) => sql`${JSON.stringify(value)}::jsonb`;
  const { rows } = await db.execute(sql`
    select complete_ingest(
      ${jobId}::uuid,
      ${result.latencyMs}::integer,
      ${analysis.sourceDurationMs}::integer,
      ${result.playbackKey},
      ${result.audioKey},
      ${transcript.model},
      ${json(result.transcriptRaw ?? null)},
      ${json(transcript)},
      ${json(analysis.silences)},
      ${json(result.edl)}
    ) as outcome`);
  return OutcomeSchema.parse(rows[0]).outcome;
}

/** The caller has checked that the project belongs to the user. */
export async function readHistory(db: Db, projectId: string) {
  const [versions, [render]] = await Promise.all([
    db
      .select({
        id: edlVersions.id,
        versionNumber: edlVersions.versionNumber,
        parentVersionId: edlVersions.parentVersionId,
        source: edlVersions.source,
        promptText: edlVersions.promptText,
        summary: sql<string | null>`${edlVersions.patchJson} ->> 'summary'`,
        createdAt: edlVersions.createdAt,
      })
      .from(edlVersions)
      .where(eq(edlVersions.projectId, projectId))
      .orderBy(asc(edlVersions.versionNumber)),
    db
      .select({
        id: renderJobs.id,
        edlVersionId: renderJobs.edlVersionId,
        status: renderJobs.status,
        progressPct: renderJobs.progressPct,
        errorCode: renderJobs.errorMessage,
        createdAt: renderJobs.createdAt,
      })
      .from(renderJobs)
      .where(eq(renderJobs.projectId, projectId))
      .orderBy(desc(renderJobs.createdAt))
      .limit(1),
  ]);
  return { versions, latestRender: render ?? null };
}
