import { applyPatch, EdlPatchResponseSchema } from "@reelchemy/edl";
import { z } from "zod";
import { listAssets } from "../db/assets";
import { addRule, listRules } from "../db/style-rules";
import {
  appendVersion,
  type ChangeOutcome,
  findSummary,
  findVersion,
  moveVersion,
  readEditState,
} from "../db/versions";
import { isMusicType } from "./asset-rules";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { parseProjectId } from "./ingest";
import { MAX_PROMPT_LENGTH } from "./limits";
import type { LlmProvider } from "./llm";
import { type PatchFailureCode, requestPatch } from "./llm/patch";
import type { Tracer } from "./llm/tracing";
import { count, log, short } from "./log";
import { requireOrigin } from "./origin";
import { planImagesOf } from "./pictures";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { DEFAULT_STYLE } from "../styles";
import { guideFor, ownCaptions, stylesOf } from "./style-rules";
import { recordModelRun } from "./telemetry";

/**
 * requestId makes a repeated request harmless. expectedVersionId is the version
 * the user was looking at, so no one overwrites an edit they have not seen.
 */
const ChangeSchema = z.strictObject({
  requestId: z.uuid(),
  expectedVersionId: z.uuid(),
});
const EditSchema = ChangeSchema.extend({ patch: EdlPatchResponseSchema });
const PromptSchema = ChangeSchema.extend({
  prompt: z.string().trim().min(1).max(MAX_PROMPT_LENGTH),
});
/** AI edits per user in ten minutes. */
const MAX_PROMPTS = 20;
/** Enough to toggle every word of the longest clip at once. */
const MAX_EDIT_LENGTH = 100_000;

async function answer(
  { db }: AuthContext,
  userId: string,
  projectId: string,
  outcome: ChangeOutcome,
  extra: { summary?: string } = {},
): Promise<Response> {
  if (outcome === "missing") throw new HttpError(404, "not_found");
  if (outcome === "stale") throw new HttpError(409, "stale_version");
  if (outcome === "empty") throw new HttpError(409, "nothing_to_change");
  // After a duplicate this can be newer than what the request once made.
  const state = await readEditState(db, userId, projectId);
  if (!state) throw new HttpError(404, "not_found");
  return Response.json({ ...state, ...extra }, { headers: { "cache-control": "no-store" } });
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
  const ready = (await listAssets(db, userId, projectId)).filter(({ status }) => status === "ready");
  const result = applyPatch(base.edl, patch, base.analysis, requestId, {
    requestedBy: "user",
    styles: await stylesOf(db, userId, await listRules(db, userId)),
    assetIds: ready.filter(({ contentType }) => !isMusicType(contentType)).map((asset) => asset.id),
    musicIds: ready.filter(({ contentType }) => isMusicType(contentType)).map((asset) => asset.id),
  });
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

const LLM_STATUS: Partial<Record<PatchFailureCode, number>> = {
  llm_timeout: 504,
  llm_cancelled: 499,
  llm_limited: 503,
  llm_rejected: 502,
  llm_unavailable: 502,
  llm_truncated: 502,
  llm_filtered: 502,
  llm_bad_answer: 502,
};
const RULES_FULL = "Your list for this style is full, so this is not kept for later videos.";

/** Asks the model for operations, then saves them like a manual edit. */
export async function savePromptEdit(
  request: Request,
  id: string,
  context: AuthContext & { llm: LlmProvider | null; trace?: Tracer | null },
): Promise<Response> {
  const { env, db, llm, trace } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(id);
  const { requestId, expectedVersionId, prompt } = await readJson(request, PromptSchema);
  if (!llm) throw new HttpError(503, "ai_not_configured");

  // Everything below is checked before the call, because each call costs money.
  const repeated = await findSummary(db, userId, projectId, requestId);
  if (repeated !== null) {
    return answer(context, userId, projectId, "duplicate", { summary: repeated });
  }
  const base = await findVersion(db, userId, projectId, expectedVersionId);
  if (!base) throw new HttpError(404, "not_found");
  if ((base.mediaExpiresAt?.getTime() ?? 0) <= Date.now()) {
    throw new HttpError(410, "media_expired");
  }
  if (!base.isCurrent) throw new HttpError(409, "stale_version");
  await takeToken(db, `prompt:${userId}`, MAX_PROMPTS);
  // The first one with this ID may still be waiting for its answer.
  await takeToken(db, `prompt-request:${userId}:${requestId}`, 1).catch((error: unknown) => {
    throw error instanceof HttpError ? new HttpError(409, "already_requested") : error;
  });

  const rules = await listRules(db, userId);
  const images = planImagesOf(await listAssets(db, userId, projectId));
  const result = await requestPatch({
    llm,
    context: { edl: base.edl, analysis: base.analysis, images, guide: await guideFor(db, userId, base.edl.style, rules) },
    styles: await stylesOf(db, userId, rules),
    prompt,
    requestId,
    signal: request.signal,
  });
  const record = (errorCode: string | null) => {
    // Not the browser's request ID, which could repeat someone else's.
    const attemptId = crypto.randomUUID();
    const stage = "ai_patch";
    trace?.({ stage, attemptId, projectId, llm, run: result.run, errorCode });
    return recordModelRun(db, { stage, userId, projectId, attemptId }, llm, result.run, errorCode);
  };
  if (!result.ok) {
    const { code, reason } = result;
    await record(code);
    console.warn(`AI edit failed: ${code}`);
    const status = LLM_STATUS[code] ?? 422;
    if (reason === undefined) throw new HttpError(status, code);
    return Response.json(
      { error: code, summary: reason },
      { status, headers: { "cache-control": "no-store" } },
    );
  }

  const { patch, edl } = result;
  /** Kept only once the edit is, so that a failed request leaves nothing behind. */
  const remember = async () => {
    const about = { userId, styleId: edl.style?.id ?? DEFAULT_STYLE, captions: ownCaptions(patch?.operations ?? []) };
    const kept = [];
    for (const rule of result.rules) kept.push(await addRule(db, { ...about, rule }));
    return kept.every(Boolean) ? result.summary : `${result.summary} ${RULES_FULL}`;
  };
  if (!patch) {
    const summary = await remember();
    await record(null);
    return answer(context, userId, projectId, "duplicate", { summary });
  }
  let outcome: ChangeOutcome;
  try {
    outcome = await appendVersion(
      db,
      { userId, projectId, requestId, expectedVersionId },
      { source: "ai_prompt", patch, edl, promptText: prompt, model: llm.model },
    );
  } catch (error) {
    await record("not_saved");
    throw error;
  }
  // The user may have changed the video while the model was thinking.
  const saved = outcome === "recorded" || outcome === "duplicate";
  await record(saved ? null : outcome === "stale" ? "stale_version" : "not_saved");
  log("edit", `${short(projectId)}: chat edit ${saved ? `saved, ${count(patch.operations.length, "change")}` : `not saved, ${outcome}`}`);
  return answer(context, userId, projectId, outcome, { summary: saved ? await remember() : result.summary });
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
