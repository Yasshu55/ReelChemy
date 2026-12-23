import { applyPatch, EdlPatchResponseSchema } from "@reelchemy/edl";
import { z } from "zod";
import {
  appendVersion,
  type ChangeOutcome,
  findVersion,
  moveVersion,
  readEditState,
} from "../db/versions";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { parseProjectId } from "./ingest";
import { requireOrigin } from "./origin";
import type { AuthContext } from "./refresh";

/**
 * requestId makes a repeated request harmless. expectedVersionId is the version
 * the user was looking at, so no one overwrites an edit they have not seen.
 */
const ChangeSchema = z.strictObject({
  requestId: z.uuid(),
  expectedVersionId: z.uuid(),
});
const EditSchema = ChangeSchema.extend({ patch: EdlPatchResponseSchema });
/** Enough to toggle every word of the longest clip at once. */
const MAX_EDIT_LENGTH = 100_000;

async function answer(
  { db }: AuthContext,
  userId: string,
  projectId: string,
  outcome: ChangeOutcome,
): Promise<Response> {
  if (outcome === "missing") throw new HttpError(404, "not_found");
  if (outcome === "stale") throw new HttpError(409, "stale_version");
  if (outcome === "empty") throw new HttpError(409, "nothing_to_change");
  // After a duplicate this can be newer than what the request once made.
  const state = await readEditState(db, userId, projectId);
  if (!state) throw new HttpError(404, "not_found");
  return Response.json(state, { headers: { "cache-control": "no-store" } });
}

/** Applies the operations of the manual controls and saves the result. */
export async function saveManualEdit(
  request: Request,
  id: string,
  context: AuthContext,
): Promise<Response> {
  const { env, db } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(id);
  const { requestId, expectedVersionId, patch } = await readJson(
    request,
    EditSchema,
    MAX_EDIT_LENGTH,
  );
  const base = await findVersion(db, userId, projectId, expectedVersionId);
  if (!base) throw new HttpError(404, "not_found");
  if ((base.mediaExpiresAt?.getTime() ?? 0) <= Date.now()) {
    throw new HttpError(410, "media_expired");
  }
  // Uses the version the user saw. Saving then checks that it is still current.
  const result = applyPatch(base.edl, patch, base.analysis, requestId);
  if (!result.ok) {
    const { code, operationIndex, reference } = result.error;
    // The reference comes from the request, so keep it short and quoted.
    const shown = JSON.stringify(reference?.slice(0, 80) ?? null);
    console.warn(`edit rejected: ${code} at ${operationIndex}, ${shown}`);
    throw new HttpError(422, code);
  }
  const outcome = await appendVersion(
    db,
    { userId, projectId, requestId, expectedVersionId },
    { source: "manual_ui", patch, edl: result.edl },
  );
  return answer(context, userId, projectId, outcome);
}

export async function moveHistory(
  request: Request,
  id: string,
  direction: "undo" | "redo",
  context: AuthContext,
): Promise<Response> {
  const { env, db } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(id);
  const change = await readJson(request, ChangeSchema);
  const outcome = await moveVersion(db, { userId, projectId, ...change }, direction);
  return answer(context, userId, projectId, outcome);
}
