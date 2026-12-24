import { findProject, readHistory } from "../db/projects";
import { findOpenProposal } from "../db/proposals";
import { type EditState, readEditState } from "../db/versions";
import { type AssetView, readAssets } from "./assets";
import { requireAuth } from "./auth";
import { HttpError } from "./http";
import { failIfOverdue, parseProjectId } from "./ingest";
import { readRun, type RunView } from "./run";
import { PLAYBACK_URL_TTL_SECONDS, presign } from "./r2";
import type { AuthContext } from "./refresh";

type Project = NonNullable<Awaited<ReturnType<typeof findProject>>>;
type History = Awaited<ReturnType<typeof readHistory>>;

/** What GET /api/projects/[id] answers, before it becomes JSON. */
export type ProjectView = Pick<
  Project,
  | "id"
  | "title"
  | "status"
  | "errorCode"
  | "createdAt"
  | "durationMs"
  | "mediaExpiresAt"
> &
  History &
  Pick<EditState, "canUndo" | "canRedo"> & {
    current: EditState["current"] | null;
    /** Signed anew on every read. Read again when they expire. */
    media: { masterUrl: string; audioUrl: string; expiresAt: Date } | null;
    /** Pictures of the user. Their links expire with those of the media. */
    assets: AssetView[];
    /** A suggested edit that waits for the user. */
    proposal: Awaited<ReturnType<typeof findOpenProposal>>;
    /** How far the automatic edit is. Null if none was asked for. */
    run: RunView | null;
  };

/** Shows one project to its owner. Also how a stuck attempt gets noticed. */
export async function showProject(
  request: Request,
  projectId: string,
  { env, db }: AuthContext,
  /** Called if an automatic edit has stopped and could go on. */
  goOn?: (projectId: string) => void,
): Promise<Response> {
  const { userId } = await requireAuth(request, env);
  const id = parseProjectId(projectId);
  let project = await findProject(db, userId, id);
  if (project && (await failIfOverdue({ env, db }, project))) {
    project = await findProject(db, userId, id);
  }
  if (!project) throw new HttpError(404, "not_found");

  const { playbackKey, audioKey, mediaExpiresAt, currentEdlVersionId } = project;
  const ready = project.status === "ready";
  const msLeft = (mediaExpiresAt?.getTime() ?? 0) - Date.now();
  if (ready && msLeft < 1_000) throw new HttpError(410, "media_expired");

  const expiresInSeconds = Math.min(
    PLAYBACK_URL_TTL_SECONDS,
    Math.floor(msLeft / 1000),
  );
  const sign = async (): Promise<ProjectView["media"]> => {
    if (!ready || !playbackKey || !audioKey) return null;
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const [masterUrl, audioUrl] = await Promise.all(
      [playbackKey, audioKey].map((key) =>
        presign(env, { method: "GET", key, expiresInSeconds }),
      ),
    );
    return masterUrl && audioUrl ? { masterUrl, audioUrl, expiresAt } : null;
  };
  const [history, state, media, assets, proposal, run] = await Promise.all([
    readHistory(db, id),
    currentEdlVersionId ? readEditState(db, userId, id) : null,
    sign(),
    ready ? readAssets({ env, db }, userId, id, expiresInSeconds) : [],
    ready ? findOpenProposal(db, userId, id) : null,
    readRun({ env, db }, userId, id),
  ]);

  if (ready && run?.canGoOn) goOn?.(id);

  // Named one by one, so storage keys and vendor data can never slip out.
  const view: ProjectView = {
    id,
    title: project.title,
    status: project.status,
    errorCode: project.errorCode,
    createdAt: project.createdAt,
    durationMs: project.durationMs,
    mediaExpiresAt,
    ...history,
    current: state?.current ?? null,
    canUndo: state?.canUndo ?? false,
    canRedo: state?.canRedo ?? false,
    media,
    assets,
    proposal,
    run: run?.view ?? null,
  };
  return Response.json(view, { headers: { "cache-control": "no-store" } });
}
