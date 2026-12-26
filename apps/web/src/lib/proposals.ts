import {
  applyGroups,
  changeScene,
  EDITORIAL_VERSION,
  firstChoice,
  type Group,
  groupAt,
  MAX_PLAN_GROUPS,
  type Plan,
  type PlanContext,
  type Storyboard,
  withNeeds,
} from "@reelchemy/editorial";
import type { Analysis } from "@reelchemy/edl";
import { z } from "zod";
import { listAssets } from "../db/assets";
import {
  approveProposal,
  dismissProposal,
  findProposal,
  finishPlan,
  openProposal,
  type Proposal,
  savePlan,
} from "../db/proposals";
import { findVersion, findVersionId, readEditState } from "../db/versions";
import { listRules } from "../db/style-rules";
import { guideFor } from "./style-rules";
import { requireAuth } from "./auth";
import { HttpError, readJson } from "./http";
import { type IngestContext, parseProjectId } from "./ingest";
import { MAX_PROMPT_LENGTH } from "./limits";
import type { LlmProvider } from "./llm";
import { CALLS } from "./llm/limits";
import type { ModelRun } from "./llm/run";
import { DEADLINE_SECONDS, drawKeyframes } from "./keyframes";
import { planTime, requestAnotherIdea, requestPlan, type ShotPicture } from "./llm/director";
import type { Tracer } from "./llm/tracing";
import { requireOrigin } from "./origin";
import { lookAtPictures, planImagesOf } from "./pictures";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { beginRender } from "./render";
import { recordModelRun } from "./telemetry";

/** Plans and other ideas per user in ten minutes. */
const MAX_PLANS = 10;
/** Added to the time of the plan, for a look at new pictures and at the footage, both at once, and all around it. */
const DEADLINE_MARGIN_MS = Math.max(CALLS.picture.timeoutMs, DEADLINE_SECONDS * 1_000) + 60_000;

const WishSchema = z.string().trim().max(MAX_PROMPT_LENGTH).optional();
const StartSchema = z.strictObject({ requestId: z.uuid(), expectedVersionId: z.uuid(), instruction: WishSchema });
const changeFields = {
  requestId: z.uuid(),
  expectedRevision: z.int().positive(),
  groupId: z.string().max(10),
};
const ChangeSchema = z.discriminatedUnion("change", [
  z.strictObject({ ...changeFields, change: z.literal("speaker_only") }),
  z.strictObject({ ...changeFields, change: z.literal("speaker_corner") }),
  z.strictObject({ ...changeFields, change: z.literal("swap_asset"), assetId: z.uuid() }),
  z.strictObject({ ...changeFields, change: z.literal("another_idea"), instruction: WishSchema }),
]);
const ApproveSchema = z.strictObject({
  requestId: z.uuid(),
  expectedVersionId: z.uuid(),
  expectedRevision: z.int().positive(),
  groupIds: z.array(z.string().max(10)).min(1).max(MAX_PLAN_GROUPS),
  export: z.boolean(),
});

/** What the browser gets, before it becomes JSON. */
export type ProposalView = Pick<Proposal, "id" | "status" | "revision" | "baseVersionId" | "errorCode"> & {
  plan: Plan | null;
  /** The video was changed since. The plan can no longer be approved. */
  stale: boolean;
  /** The pauses in the sound. With them the browser can try out the ideas. */
  silences: Analysis["silences"];
};

type Found = NonNullable<Awaited<ReturnType<typeof findProposal>>>;
const json = (value: object, status = 200) =>
  Response.json(value, { status, headers: { "cache-control": "no-store" } });

function answer({ id, status, revision, baseVersionId, errorCode, planJson, isStale, silences }: Found): Response {
  const view: ProposalView = {
    id, status, revision, baseVersionId, errorCode, plan: planJson, stale: isStale, silences,
  };
  return json(view);
}

type PlanningContext = IngestContext & { llm: LlmProvider | null; trace?: Tracer | null };

async function authorize(request: Request, { env }: AuthContext, projectId: string, proposalId?: string) {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  return {
    userId,
    projectId: parseProjectId(projectId),
    id: proposalId === undefined ? "" : parseProjectId(proposalId),
  };
}
type Owner = Awaited<ReturnType<typeof authorize>>;
type ProjectOwner = Pick<Owner, "userId" | "projectId">;
/** `runId` is given for an automatic edit, so that its cost can be told apart. */
type Payer = ProjectOwner & { runId?: string };

/** Fails a plan whose deadline has passed, for example after a crash. */
async function readProposal({ db }: AuthContext, { userId, projectId, id }: Owner): Promise<Found> {
  const find = () => findProposal(db, userId, projectId, { id });
  let found = await find();
  if (found?.status === "planning" && found.deadline.getTime() <= Date.now()) {
    await finishPlan(db, { id, userId, projectId }, { errorCode: "plan_deadline" });
    found = await find();
  }
  if (!found) throw new HttpError(404, "not_found");
  return found;
}

/** The version that a plan is about, and the images it may show. */
export async function readBase(
  { db }: AuthContext,
  { userId, projectId }: ProjectOwner,
  versionId: string,
  proposalId: string,
): Promise<PlanContext> {
  const base = await findVersion(db, userId, projectId, versionId);
  if (!base) throw new HttpError(404, "not_found");
  if ((base.mediaExpiresAt?.getTime() ?? 0) <= Date.now()) throw new HttpError(410, "media_expired");
  const images = planImagesOf(await listAssets(db, userId, projectId));
  return { edl: base.edl, analysis: base.analysis, images, proposalId, guide: await guideFor(db, userId, base.edl.style, await listRules(db, userId)) };
}

/** Stores what the calls cost, also when they failed. Not in the user's way. */
export async function recordRun(
  { db, trace }: PlanningContext,
  { userId, projectId, runId }: Payer,
  llm: LlmProvider,
  run: ModelRun,
  errorCode: string | null,
) {
  const about = { stage: "ai_plan" as const, projectId, attemptId: crypto.randomUUID(), promptVersion: EDITORIAL_VERSION };
  // A plan that was too long never reached the model.
  if (run.calls.length === 0) return;
  trace?.({ ...about, llm, run, errorCode });
  await recordModelRun(db, { ...about, userId, runId: runId ?? null }, llm, run, errorCode);
}

/**
 * Asks for a plan and stores it, or why there is none. Returns the ID of the
 * proposal. `findsClips` lets scenes ask for clips that are still to be found.
 */
export async function makePlan(
  context: PlanningContext & { llm: LlmProvider },
  { userId, projectId, runId }: Payer,
  { requestId, versionId, wish, findsClips, drawsGraphics = false, thinks = false, story, shots }: {
    requestId: string;
    versionId: string;
    wish: string | null;
    findsClips: boolean;
    /** The same for graphics that a model still has to write. */
    drawsGraphics?: boolean;
    /** Whether a critic reads the plan. Nobody waits in front of an automatic edit, so it has the time. */
    thinks?: boolean;
    story?: Storyboard;
    /** Stills of the raw footage. Without them they are asked for here. */
    shots?: readonly ShotPicture[];
  },
): Promise<string> {
  const { db, llm } = context;
  const proposalId = crypto.randomUUID();
  const base = await readBase(context, { userId, projectId }, versionId, proposalId);
  await takeToken(db, `plan:${userId}`, MAX_PLANS);
  const owned = { userId, projectId, id: proposalId };
  const payer = { userId, projectId, ...(runId === undefined ? {} : { runId }) };
  const outcome = await openProposal(
    db,
    { ...owned, requestId, expectedVersionId: versionId },
    { deadline: new Date(Date.now() + planTime(base, thinks) + DEADLINE_MARGIN_MS), model: llm.model, promptVersion: EDITORIAL_VERSION },
  );
  if (outcome === "missing") throw new HttpError(404, "not_found");
  if (outcome === "stale") throw new HttpError(409, "stale_version");
  if (outcome === "open") throw new HttpError(409, "proposal_open");
  if (outcome === "recorded") {
    try {
      const [looked, seen] = await Promise.all([
        lookAtPictures(context, await listAssets(db, userId, projectId), llm),
        shots ?? drawKeyframes(context, payer, base, llm),
      ]);
      await recordRun(context, payer, llm, looked.run, null);
      const sees = { ...base, images: planImagesOf(looked.assets), ...(story ? { story } : {}) };
      const result = await requestPlan(llm, { ...sees, ...(findsClips ? { newClipId: () => crypto.randomUUID() } : {}), ...(drawsGraphics ? { newGraphicId: () => crypto.randomUUID() } : {}) }, wish, { thinks, shots: seen });
      const errorCode = result.ok ? null : result.code;
      if (errorCode) console.warn(`AI plan failed: ${errorCode}`);
      await finishPlan(db, owned, result.ok ? { plan: result.value } : { errorCode: result.code });
      await recordRun(context, payer, llm, result.run, errorCode);
    } catch (error) {
      await finishPlan(db, owned, { errorCode: "plan_failed" });
      throw error;
    }
  }
  const found = await findProposal(db, userId, projectId, { requestId });
  if (!found) throw new HttpError(404, "not_found");
  return found.id;
}

/**
 * Suggests an edit of the version the user sees. The request stays open while
 * the model thinks. If the browser leaves, the plan is still saved, and the
 * project names it.
 */
export async function startProposal(request: Request, id: string, context: PlanningContext): Promise<Response> {
  const { db, llm } = context;
  const owner = await authorize(request, context, id);
  const { userId, projectId } = owner;
  const { requestId, expectedVersionId, instruction } = await readJson(request, StartSchema);
  if (!llm) throw new HttpError(503, "ai_not_configured");

  // Everything below is checked before the call, because each call costs money.
  const repeated = await findProposal(db, userId, projectId, { requestId });
  if (repeated) return answer(await readProposal(context, { ...owner, id: repeated.id }));
  const proposalId = await makePlan({ ...context, llm }, owner, {
    requestId,
    versionId: expectedVersionId,
    wish: instruction || null,
    findsClips: false,
  });
  return answer(await readProposal(context, { ...owner, id: proposalId }));
}

export async function showProposal(request: Request, id: string, proposalId: string, context: AuthContext): Promise<Response> {
  const { userId } = await requireAuth(request, context.env);
  return answer(await readProposal(context, { userId, projectId: parseProjectId(id), id: parseProjectId(proposalId) }));
}

/** Whether a changed idea works, next to those that still do. */
function findFault(context: PlanContext, plan: Plan, groupId: string): string | null {
  const accepted = withNeeds(plan.groups, firstChoice(plan.groups), groupId);
  for (;;) {
    const { result } = applyGroups(context, plan, accepted);
    if (result.ok) return null;
    const { code, operationIndex } = result.error;
    const atFault = groupAt(plan.groups, operationIndex)?.id;
    // Another idea may have lost its image. That is not the fault of this one.
    if (atFault === undefined || atFault === groupId) return code;
    if (!accepted.delete(atFault)) return code;
  }
}

/** Changes one idea. The others stay exactly as they are. */
export async function changeProposal(
  request: Request,
  id: string,
  proposalId: string,
  context: PlanningContext,
): Promise<Response> {
  const { db, llm } = context;
  const owner = await authorize(request, context, id, proposalId);
  const change = await readJson(request, ChangeSchema);
  const { requestId, expectedRevision, groupId } = change;
  const found = await readProposal(context, owner);
  if (found.requestIds.includes(requestId)) return answer(found);
  const plan = found.planJson;
  if (found.status !== "ready" || !plan) throw new HttpError(409, "proposal_closed");
  if (found.revision !== expectedRevision) throw new HttpError(409, "stale_proposal");
  if (found.isStale) throw new HttpError(409, "stale_version");
  const group = plan.groups.find((one) => one.id === groupId);
  if (!group) throw new HttpError(404, "not_found");
  const base = await readBase(context, owner, found.baseVersionId, proposalId);

  let changed: Group | null;
  if (change.change === "another_idea") {
    if (group.kind !== "scene") throw new HttpError(422, "change_not_possible");
    if (!llm) throw new HttpError(503, "ai_not_configured");
    await takeToken(db, `plan:${owner.userId}`, MAX_PLANS);
    // The first one with this ID may still be waiting for its answer.
    await takeToken(db, `plan-request:${owner.userId}:${requestId}`, 1).catch((error: unknown) => {
      throw error instanceof HttpError ? new HttpError(409, "already_requested") : error;
    });
    const result = await requestAnotherIdea(llm, base, plan, group, change.instruction || null);
    await recordRun(context, owner, llm, result.run, result.ok ? null : result.code);
    if (!result.ok) throw new HttpError(502, result.code);
    changed = result.value;
  } else {
    if (change.change === "swap_asset" && !base.images.some((image) => image.id === change.assetId)) {
      throw new HttpError(422, "unknown_asset");
    }
    changed = changeScene(group, change);
  }
  if (!changed) throw new HttpError(422, "change_not_possible");
  const next: Plan = { ...plan, groups: plan.groups.map((one) => (one.id === groupId ? changed : one)) };
  const fault = findFault(base, next, groupId);
  if (fault) throw new HttpError(422, fault);
  const saved = await savePlan(db, owner, { requestId, expectedRevision, plan: next, groupId, change: change.change });
  if (!saved) throw new HttpError(409, "stale_proposal");
  return answer(await readProposal(context, owner));
}

/**
 * Turns the accepted ideas into one new version, and exports exactly that
 * version if asked to. No model takes part. A repeated request gets the same
 * version and the same export.
 */
export async function acceptProposal(
  request: Request,
  id: string,
  proposalId: string,
  context: IngestContext,
): Promise<Response> {
  const { db } = context;
  const owner = await authorize(request, context, id, proposalId);
  const { userId, projectId } = owner;
  const { requestId, expectedVersionId, expectedRevision, groupIds, export: wantsExport } = await readJson(request, ApproveSchema);
  const found = await readProposal(context, owner);
  let versionId = found.resultVersionId;
  if (versionId === null || versionId !== (await findVersionId(db, projectId, requestId))) {
    const plan = found.planJson;
    if (found.status !== "ready" || !plan) throw new HttpError(409, "proposal_closed");
    if (found.revision !== expectedRevision) throw new HttpError(409, "stale_proposal");
    if (found.isStale || found.baseVersionId !== expectedVersionId) throw new HttpError(409, "stale_version");

    const accepted = new Set(groupIds);
    const chosen = plan.groups.filter((group) => accepted.has(group.id));
    if (chosen.length !== groupIds.length) throw new HttpError(400, "invalid_request");
    const lonely = chosen.find(({ needs }) => needs.some((need) => !accepted.has(need)));
    if (lonely) return json({ error: "needs_group", groupId: lonely.id }, 422);
    const base = await readBase(context, owner, expectedVersionId, proposalId);
    const { patch, result } = applyGroups(base, plan, accepted);
    if (!result.ok) {
      const { code, operationIndex } = result.error;
      console.warn(`proposal refused: ${code}`);
      return json({ error: code, groupId: groupAt(plan.groups, operationIndex)?.id ?? null }, 422);
    }
    const outcome = await approveProposal(
      db,
      { ...owner, requestId, expectedVersionId },
      { revision: expectedRevision, accepted: chosen.map((group) => group.id), patch, edl: result.edl },
    );
    if (outcome === "missing") throw new HttpError(404, "not_found");
    if (outcome === "stale") throw new HttpError(409, "stale_version");
    if (outcome === "changed") throw new HttpError(409, "stale_proposal");
    versionId = await findVersionId(db, projectId, requestId);
  }

  // The edit is saved. A problem with the export must not hide that.
  const started =
    wantsExport && versionId
      ? await beginRender(context, { userId, projectId, requestId, versionId }).catch((error: unknown) => {
          if (error instanceof HttpError) return { error: error.code };
          throw error;
        })
      : null;
  const state = await readEditState(db, userId, projectId);
  if (!state) throw new HttpError(404, "not_found");
  return json({ ...state, export: started });
}

export async function closeProposal(request: Request, id: string, proposalId: string, context: AuthContext): Promise<Response> {
  const owner = await authorize(request, context, id, proposalId);
  await readProposal(context, owner);
  await dismissProposal(context.db, owner);
  return answer(await readProposal(context, owner));
}
