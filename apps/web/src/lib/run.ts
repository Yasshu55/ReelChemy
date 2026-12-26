// The way from a processed video to the finished MP4 without a click
// (SPEC.md §6.9). Each step is noted before it starts. If the process ends in
// the middle, the next one that looks at the project goes on from there.
import { firstChoice, type Group } from "@reelchemy/editorial";
import { applyPatch, type EdlPatchResponse } from "@reelchemy/edl";
import { z } from "zod";
import { listAssets } from "../db/assets";
import { findProject } from "../db/projects";
import { approveProposal, dismissProposal, findProposal, finishPlan, savePlan } from "../db/proposals";
import { claimRun, type EditRun, findRun, isIdle, keepRun, LEASE_RENEWAL_MS, moveRun, restartRun, saveRun } from "../db/runs";
import { listRules } from "../db/style-rules";
import { RUN_FORMATS, RUN_MODES, RUN_PACES } from "../db/schema";
import { DEFAULT_STYLE, findStyle } from "../styles";
import { failOverdueStyles, findReadyStyle, findUserStyle } from "../db/user-styles";
import { appendVersion, findVersion } from "../db/versions";
import { requireAuth } from "./auth";
import { checkEdit, settle } from "./check";
import { type ClipSearch, fetchFootage, findFootage, type Found, waitForAssets } from "./footage";
import { drawKeyframes } from "./keyframes";
import { HttpError, readJson } from "./http";
import { makeGraphics } from "./graphics";
import { type IngestContext, parseProjectId } from "./ingest";
import { MAX_PROMPT_LENGTH, MAX_TAG_LENGTH } from "./limits";
import { count, log, seconds, short } from "./log";
import { listModels, type LlmProvider } from "./llm";
import { requestStory } from "./llm/director";
import { newRun } from "./llm/run";
import type { Tracer } from "./llm/tracing";
import { requireOrigin } from "./origin";
import { lookAtPictures, planImagesOf } from "./pictures";
import { makePlan, readBase, recordRun } from "./proposals";
import { takeToken } from "./rate-limit";
import type { AuthContext } from "./refresh";
import { beginRender } from "./render";
import { readReferences } from "./references";
import { drawStills } from "./stills";
import { ownStyle } from "./style-rules";
import { recordWorkerTime } from "./telemetry";

/** How long the pictures of the user may take, and later the download of the clips. */
const PICTURES_WAIT_MS = 90_000;
const CLIPS_WAIT_MS = 200_000;
const STYLE_POLL_MS = 3_000;

export type RunContext = IngestContext & {
  /** The model that a run asks for. Null if none is set up. */
  chooseLlm: (model: string) => LlmProvider | null;
  trace?: Tracer | null;
};

const ChoiceSchema = z.strictObject({
  mode: z.enum(RUN_MODES),
  /** One of the set up models. The first of them if left out. */
  model: z.string().max(100).optional(),
  pace: z.enum(RUN_PACES).default("gentle"),
  format: z.enum(RUN_FORMATS).default("auto"),
  /** A folder, or a private style of the user. */
  style: z.string().max(40).default(DEFAULT_STYLE),
  /** A reference video that was uploaded with this project. The edit waits for its style. */
  referenceId: z.uuid().optional(),
  footage: z.boolean().default(true),
  wish: z.string().trim().max(MAX_PROMPT_LENGTH).optional(),
  /** Names a comparison. It is printed in a terminal, so it must not hold control characters. */
  tag: z.string().trim().max(MAX_TAG_LENGTH).regex(/^[^\p{Cc}\p{Cf}]*$/u).optional(),
});
const noStore = { headers: { "cache-control": "no-store" } };

/** Stores what should happen once the video has been read. */
export async function requestRun(request: Request, id: string, { env, db }: AuthContext): Promise<Response> {
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(id);
  const { wish, tag, referenceId, model: wanted, ...choice } = await readJson(request, ChoiceSchema);
  const models = listModels(env);
  if (wanted !== undefined && !models.some(({ id }) => id === wanted)) throw new HttpError(400, "invalid_request");
  if (!findStyle(choice.style) && !(await findReadyStyle(db, userId, choice.style))) throw new HttpError(400, "invalid_request");
  if (referenceId && (await findUserStyle(db, userId, referenceId))?.projectId !== projectId) throw new HttpError(400, "invalid_request");
  // "none" stands for a run without any model. It gets captions only.
  const model = wanted ?? models[0]?.id ?? "none";
  await takeToken(db, `run:${userId}`, 30);
  if (await saveRun(db, { userId, projectId }, { ...choice, referenceStyleId: referenceId ?? null, model, wish: wish || null, tag: tag || null })) return Response.json({ saved: true }, noStore);
  throw (await findProject(db, userId, projectId)) ? new HttpError(409, "already_started") : new HttpError(404, "not_found");
}

/** Goes on after a failure. A plan that was applied is not made again. */
export async function retryRun(request: Request, id: string, context: RunContext, later: (work: () => Promise<void>) => void): Promise<Response> {
  const { env, db } = context;
  requireOrigin(request, env);
  const { userId } = await requireAuth(request, env);
  const projectId = parseProjectId(id);
  await takeToken(db, `run:${userId}`, 30);
  const run = await findRun(db, userId, projectId);
  if (!run) throw new HttpError(404, "not_found");
  const proposal = await findProposal(db, userId, projectId, { requestId: run.id });
  const isDone = run.mode === "captions" || proposal?.status === "approved";
  if ((await restartRun(db, run, isDone ? "export" : "waiting")) && proposal && !isDone) {
    // Another plan can only be made once this one is closed.
    await dismissProposal(db, { userId, projectId, id: proposal.id });
  }
  later(() => driveRun(context, projectId));
  return Response.json({ restarted: true }, { status: 202, ...noStore });
}

/** What the browser sees of a run. */
export type RunView = Pick<EditRun, "mode" | "model" | "pace" | "format" | "style" | "footage" | "step" | "note" | "checks" | "errorCode" | "renderJobId"> & {
  /** Whether its style comes from a reference video. */
  hasReference: boolean;
  /** Cuts that the plan was not sure about. They were not made. */
  leftOut: Pick<Group, "id" | "reason" | "operations">[];
};

export async function readRun({ db }: AuthContext, userId: string, projectId: string): Promise<{ view: RunView; canGoOn: boolean } | null> {
  const run = await findRun(db, userId, projectId);
  if (!run) return null;
  const { mode, model, pace, format, style, footage, step, note, checks, errorCode, renderJobId, proposalId, referenceStyleId } = run;
  const proposal = proposalId ? await findProposal(db, userId, projectId, { id: proposalId }) : null;
  const leftOut = (proposal?.status === "approved" ? (proposal.planJson?.groups ?? []) : [])
    .filter(({ kind, uncertain, needs }) => kind === "cut" && uncertain && needs.length === 0)
    .map(({ id, reason, operations }) => ({ id, reason, operations }));
  return { view: { mode, model, pace, format, style, footage, step, note, checks, errorCode, renderJobId, hasReference: referenceStyleId !== null, leftOut }, canGoOn: isIdle(run) };
}

/** Another process has taken over, so this one stops without a trace. */
class TakenOver extends Error {}

/** Works on a run until its export has started. Safe to call at any time. */
export async function driveRun(context: RunContext, projectId: string): Promise<void> {
  const { db } = context;
  const run = await claimRun(db, projectId);
  if (!run) return;
  const startedAt = Date.now();
  const say = (message: string) => log("edit", `${short(projectId)}: ${message}`);
  say(`started, ${run.mode === "full" ? `full edit with ${run.model}` : "captions only"}, style ${run.style}`);
  const move = async (change: Parameters<typeof moveRun>[2]) => {
    if (!(await moveRun(db, run, change))) throw new TakenOver();
    if (change.note) say(`goes on without everything, ${change.note}`);
    if (change.step) say(change.step === "rendering" ? `edit ready after ${seconds(Date.now() - startedAt)}, the export has started` : `step ${change.step}`);
  };
  // Planning a long video takes far longer than the lease.
  const alive = setInterval(() => void keepRun(db, run).catch(() => undefined), LEASE_RENEWAL_MS);
  try {
    const styled = await useReference(context, run, move);
    // Kept from here on, also if another process goes on.
    if (styled) await move({ note: styled });
    const known = styled ?? run.note;
    if (run.mode === "full" && run.step !== "export") {
      const note = await makeEdit(context, run, move).catch((error: unknown) => {
        if (error instanceof HttpError) return error.code;
        throw error;
      });
      await move({ step: "export", note: note ?? known });
    } else {
      await move({ step: "export" });
    }
    const { userId } = run;
    const project = await findProject(db, userId, projectId);
    if (!project?.currentEdlVersionId) throw new HttpError(404, "not_found");
    const started = await beginRender(context, { userId, projectId, requestId: run.id, versionId: project.currentEdlVersionId });
    if ("error" in started) throw new HttpError(409, started.error);
    await move({ step: "rendering", renderJobId: started.id });
  } catch (error) {
    if (error instanceof TakenOver) return;
    // Only a name of its own is safe to log. Others can hold a prompt or a URL.
    const errorCode = error instanceof HttpError ? error.code : "run_failed";
    console.error(`automatic edit failed: ${errorCode} (${error instanceof Error ? error.name : "unknown"})`);
    await moveRun(db, run, { step: "failed", errorCode });
  } finally {
    clearInterval(alive);
  }
}

/**
 * Waits for the style of a reference video and gives it to the project. Null,
 * or why the video keeps the style that was chosen beside it.
 */
async function useReference(context: RunContext, run: EditRun, move: (change: Parameters<typeof moveRun>[2]) => Promise<void>): Promise<string | null> {
  const { db } = context;
  const { userId, projectId, id: requestId, referenceStyleId, step } = run;
  // Later than this the plan was made for a style, or the export had begun.
  if (!referenceStyleId || !["waiting", "style"].includes(step)) return null;
  await move({ step: "style" });
  const find = async () => {
    await failOverdueStyles(db, userId);
    return findUserStyle(db, userId, referenceStyleId);
  };
  let made = await find();
  // Its own deadline ends this.
  while (made?.status === "processing") {
    await new Promise((resolve) => setTimeout(resolve, STYLE_POLL_MS));
    made = await find();
  }
  if (made?.status !== "ready" || !made.styleJson) return "reference_failed";

  const project = await findProject(db, userId, projectId);
  const versionId = project?.currentEdlVersionId;
  const base = versionId ? await findVersion(db, userId, projectId, versionId) : null;
  // After a retry it is there already, or the user has chosen another one.
  if (!versionId || !base || base.edl.style?.id !== run.style) return null;
  const rules = await listRules(db, userId);
  const styleId = made.styleJson.id;
  const patch: EdlPatchResponse = { summary: `Uses the style of your reference video, ${made.name}.`, operations: [{ op: "set_style", styleId }] };
  const result = applyPatch(base.edl, patch, base.analysis, requestId, { requestedBy: "user", styles: [ownStyle(made.styleJson, rules)] });
  if (!result.ok) return "reference_failed";
  // The ID of the run belongs to the version that its plan makes.
  const outcome = await appendVersion(db, { userId, projectId, requestId: crypto.randomUUID(), expectedVersionId: versionId }, { source: "manual_ui", patch, edl: result.edl });
  return outcome === "recorded" ? null : "reference_failed";
}

/** Plans and applies the edit. Null, or why the video keeps its captions only. */
async function makeEdit(
  context: RunContext,
  run: EditRun,
  move: (change: Parameters<typeof moveRun>[2]) => Promise<void>,
): Promise<string | null> {
  const { db } = context;
  const { userId, projectId, id: requestId } = run;
  const owner = { userId, projectId };
  const payer = { ...owner, runId: requestId };
  const llm = context.chooseLlm(run.model);
  if (!llm) return "ai_not_configured";
  const planning = { ...context, llm };

  let proposal = await findProposal(db, userId, projectId, { requestId });
  if (proposal?.status === "planning") {
    // The process that asked is gone, and its answer with it.
    await finishPlan(db, { ...owner, id: proposal.id }, { errorCode: "plan_failed" });
    return "plan_failed";
  }
  if (!proposal) {
    await move({ step: "pictures" });
    const uploaded = await findProject(db, userId, projectId);
    if (!uploaded?.currentEdlVersionId) return "plan_failed";
    // Both wait for the worker, so they do it together.
    const [shots, looked] = await Promise.all([
      readBase(context, owner, uploaded.currentEdlVersionId, requestId).then((base) => drawKeyframes(context, payer, base, llm)),
      waitForAssets(context, owner, PICTURES_WAIT_MS).then(async () => lookAtPictures(context, await listAssets(db, userId, projectId), llm)),
    ]);
    await recordRun(planning, payer, llm, looked.run, null);
    const project = await findProject(db, userId, projectId);
    if (!project?.currentEdlVersionId) return "plan_failed";
    await move({ step: "storyboard" });
    const { run: reading, story } = await requestStory(llm, await readBase(context, owner, project.currentEdlVersionId, requestId), run.wish, shots);
    await recordRun(planning, payer, llm, reading, null);
    await move({ step: "planning" });
    const id = await makePlan(planning, payer, {
      requestId,
      versionId: project.currentEdlVersionId,
      wish: run.wish,
      // Without a contact for Wikimedia nothing can be found, and the plan should know.
      findsClips: run.footage && context.env.WIKIMEDIA_CONTACT !== undefined,
      drawsGraphics: true,
      thinks: true,
      shots,
      ...(story ? { story } : {}),
    });
    proposal = await findProposal(db, userId, projectId, { id });
  }
  if (!proposal) return "plan_failed";
  if (proposal.status === "approved") return null;
  const { planJson: plan, baseVersionId, revision, id } = proposal;
  if (proposal.status !== "ready" || !plan) return proposal.errorCode ?? "plan_failed";
  await move({ step: "clips", proposalId: id });

  const base = await readBase(context, owner, baseVersionId, id);
  // Doubtful scenes are not shown, so their clips are not needed.
  const accepted = firstChoice(plan.groups);
  const groups = plan.groups.filter((group) => accepted.has(group.id));
  let searches: ClipSearch[] = [];
  if (plan.footage) {
    const clips = newRun();
    let found: Found[] = [];
    try {
      ({ found, searches } = await findFootage(context, { groups, footage: plan.footage, edl: base.edl, llm, run: clips }));
    } finally {
      await recordRun(planning, payer, llm, clips, null);
    }
    await fetchFootage(context, owner, found, CLIPS_WAIT_MS);
  }
  const assets = await listAssets(db, userId, projectId);
  for (const one of searches) {
    const chosen = one.options.find(({ state }) => state === "chosen");
    if (chosen && !assets.some(({ sourceUrl, status }) => sourceUrl === chosen.pageUrl && status === "ready")) one.outcome = "failed";
  }

  const sees = { ...base, images: planImagesOf(assets) };
  const planned = settle(sees, plan);
  if (!planned) return "no_ideas";
  if (plan.graphics) await move({ step: "graphics" });
  const drawn = await makeGraphics(context, owner, { plan, edl: planned.edl, llm }, {
    asked: (used) => recordRun(planning, payer, llm, used, null),
    drew: (latencyMs, errorCode) => recordWorkerTime(db, { ...payer, stage: "graphic", attemptId: crypto.randomUUID(), provider: "worker", latencyMs, errorCode }),
  });
  const first = drawn === plan ? planned : settle(sees, drawn);
  if (!first) return "no_ideas";
  await move({ step: "checking" });
  const looking = newRun();
  const references = llm.canSee ? await readReferences(context, userId, first.edl.style?.id) : [];
  const { settled, checks, plan: checked } = await checkEdit(llm, looking, sees, { plan: drawn, settled: first }, {
    references,
    draw: async (edl, frames, endsAt) => {
      const startedAt = Date.now();
      const stills = await drawStills(context, owner, edl, frames, endsAt);
      // The worker sends no report, so this is how long the edit waited for it.
      await recordWorkerTime(db, { ...payer, stage: "stills", attemptId: crypto.randomUUID(), provider: "worker", latencyMs: Date.now() - startedAt, errorCode: stills ? null : "no_stills" });
      return stills;
    },
  }).finally(() => recordRun(planning, payer, llm, looking, null));
  await move({ step: "saving", checks: { ...checks, ...(searches.length > 0 ? { clips: searches } : {}) } });
  if (settled) log("edit", `${short(projectId)}: ${count(settled.accepted.length, "idea")} of ${plan.groups.length + plan.dropped} are in the video, ${count(settled.edl.scenes?.length ?? 0, "scene")}`);
  if (!settled) return "no_ideas";
  let current = revision;
  if (checked !== plan) {
    const saved = await savePlan(db, { ...owner, id }, { requestId: crypto.randomUUID(), expectedRevision: revision, plan: checked, groupId: "all", change: "checked" });
    if (!saved) return "stale_version";
    current += 1;
  }
  const outcome = await approveProposal(
    db,
    { ...owner, id, requestId, expectedVersionId: baseVersionId },
    { revision: current, accepted: settled.accepted, patch: settled.patch, edl: settled.edl },
  );
  // The user was faster and changed the video. Their version is exported.
  return outcome === "recorded" || outcome === "duplicate" ? null : "stale_version";
}
