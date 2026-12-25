// How the editor starts, follows and downloads an export.
import type { RenderView } from "./render";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** RenderView after its trip through JSON, as far as the page needs it. */
export type ExportState = Pick<RenderView, "status" | "progressPct" | "errorCode" | "checks"> & {
  downloadUrl: string | null;
};

const MESSAGES: Record<string, string> = {
  render_deadline: "The export took too long. Please try again.",
  render_no_bundle: "The export service is still getting ready. Please try again in a minute.",
  render_worker_unreachable: "The export service is not running.",
  worker_unreachable: "The export service is not running.",
  download_source_missing: "This video was deleted after 7 days. Please upload it again.",
  media_expired: "This video was deleted after 7 days. Please upload it again.",
  export_expired: "This export was deleted after 7 days. Please export it again.",
  asset_missing: "A picture in this video is no longer available. Remove its scene or add the picture again.",
  render_asset_missing: "A picture in this video is no longer available. Remove its scene or add the picture again.",
  rate_limited: "Too many exports. Please wait ten minutes.",
  signed_out: "Your session ended. Please sign in again.",
};
export const describeExportFailure = (code: string | null) =>
  MESSAGES[code ?? ""] ?? "The export failed. Please try again.";

const errorOf = async (response: Response) =>
  response.status === 401
    ? "signed_out"
    : (((await response.json()) as { error?: string }).error ?? "failed");

/** Resolves to the export's ID, or to an error code. */
export async function startExport(
  apiFetch: ApiFetch,
  projectId: string,
  versionId: string,
): Promise<{ id: string } | { errorCode: string }> {
  const body = JSON.stringify({ requestId: crypto.randomUUID(), versionId });
  const post = () =>
    apiFetch(`/api/projects/${projectId}/render`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
  try {
    // A lost answer is asked for again. The same ID makes only one export.
    const response = await post().catch(post);
    if (!response.ok) return { errorCode: await errorOf(response) };
    return (await response.json()) as { id: string };
  } catch {
    return { errorCode: "failed" };
  }
}

/** Resolves to null if it could not be read this time. */
export async function readExport(
  apiFetch: ApiFetch,
  projectId: string,
  id: string,
): Promise<ExportState | null> {
  try {
    const response = await apiFetch(`/api/projects/${projectId}/render/${id}`);
    if ([401, 404, 410].includes(response.status)) {
      return { status: "failed", progressPct: 0, errorCode: await errorOf(response), checks: null, downloadUrl: null };
    }
    if (!response.ok) return null;
    const { status, progressPct, errorCode, checks, download } = (await response.json()) as RenderView;
    return { status, progressPct, errorCode, checks, downloadUrl: download?.url ?? null };
  } catch {
    return null;
  }
}
