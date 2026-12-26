// Reads what is needed for the report of automatic edits (SPEC.md §7.11).
import { formatOf, FPS, buildSchedule, drawnEdit, type EdlV1, sceneStatus } from "@reelchemy/edl";
import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { type ReportRow, type RunReport, summarize } from "../lib/run-report.ts";
import type { Db } from "./client";
import { editRuns, edlVersions, pipelineRuns, projects, renderJobs } from "./schema.ts";

/** What is in a finished edit. Hidden scenes are not in the video. */
function factsOf(edl: EdlV1) {
  const status = sceneStatus(edl);
  const scenes = (drawnEdit(edl).scenes ?? []).filter(({ id }) => status.get(id)?.active);
  return {
    format: formatOf(edl.meta),
    ...(edl.style ? { style: edl.style.id } : {}),
    finalMs: Math.round((buildSchedule(edl.keepSegments).durationInFrames / FPS) * 1_000),
    scenes: scenes.length,
    clips: scenes.flatMap(({ elements }) => elements).filter(({ kind }) => kind === "clip").length,
    // Only films that fit. The others are not in the video either.
    graphics: scenes.flatMap(({ elements }) => elements).filter(({ kind }) => kind === "generated").length,
  };
}

/**
 * The newest automatic edits first. The dashboard names the signed-in user.
 * Only the owner's script on their own computer asks for everyone.
 */
export async function listRunReports(db: Db, { owner, tag, limit = 50 }: { owner: { userId: string } | "everyone"; tag?: string | undefined; limit?: number }): Promise<RunReport[]> {
  const wanted: SQL[] = [
    ...(owner === "everyone" ? [] : [eq(editRuns.userId, owner.userId)]),
    ...(tag === undefined ? [] : [eq(editRuns.tag, tag)]),
  ];
  const runs = await db
    .select({ run: editRuns, title: projects.title, sourceMs: projects.rawDurationMs, head: projects.currentEdlVersionId, exported: renderJobs.edlVersionId })
    .from(editRuns)
    .innerJoin(projects, and(eq(projects.id, editRuns.projectId), eq(projects.userId, editRuns.userId)))
    .leftJoin(renderJobs, and(eq(renderJobs.id, editRuns.renderJobId), eq(renderJobs.projectId, editRuns.projectId)))
    .where(and(...wanted))
    .orderBy(desc(editRuns.createdAt), desc(editRuns.id))
    .limit(limit);
  if (runs.length === 0) return [];
  const projectIds = runs.map(({ run }) => run.projectId);
  // What was exported, because the user may have changed the video since.
  const versionIds = runs.flatMap(({ exported, head }) => exported ?? head ?? []);
  const [rows, versions] = await Promise.all([
    db.select().from(pipelineRuns).where(and(inArray(pipelineRuns.projectId, projectIds), ...(owner === "everyone" ? [] : [eq(pipelineRuns.userId, owner.userId)]))),
    versionIds.length === 0 ? [] : db.select({ id: edlVersions.id, projectId: edlVersions.projectId, edl: edlVersions.edlJson }).from(edlVersions).where(and(inArray(edlVersions.id, versionIds), inArray(edlVersions.projectId, projectIds))),
  ]);
  const rowsOf = new Map<string, ReportRow[]>(projectIds.map((id) => [id, []]));
  for (const row of rows) rowsOf.get(row.projectId)?.push(row);
  const edlOf = new Map(versions.map(({ projectId, edl }) => [projectId, edl]));
  return runs.map(({ run, title, sourceMs }) => {
    const edl = edlOf.get(run.projectId);
    const { checks } = run;
    return summarize(
      {
        projectId: run.projectId, title, tag: run.tag, startedAt: run.createdAt, mode: run.mode, model: run.model, exportId: run.renderJobId, sourceMs,
        state: run.errorCode ?? (run.note && run.note !== "reference_failed" ? `captions only (${run.note})` : run.step === "rendering" ? "exported" : run.step),
        style: run.style, format: run.format, finalMs: null, scenes: null, clips: null, graphics: null,
        ...(edl ? factsOf(edl) : {}),
        faultsFound: checks && !checks.skipped ? checks.found : null,
        faultsFixed: checks && !checks.skipped ? checks.fixed : null,
      },
      rowsOf.get(run.projectId) ?? [],
    );
  });
}
