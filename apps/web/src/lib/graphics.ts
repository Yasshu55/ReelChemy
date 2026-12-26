// Has a model write the motion graphics that a plan asks for, and the worker
// draw them as see-through films (SPEC.md §7.10). The code goes to the worker
// and nowhere else: it is never run here and never stored. A graphic that does
// not work out gives way to the usual element that the plan names for it, so
// this never stops an edit.
import {
  askForGraphic, askToFixGraphic, findGraphic, type Graphic, GRAPHIC_SYSTEM, type Group, type Plan, readGraphic, settleGraphic,
} from "@reelchemy/editorial";
import { type EdlV1, type GeneratedPlan, generatedPlans, placeWords } from "@reelchemy/edl";
import { graphicLook } from "@reelchemy/remotion/graphic-look";
import { z } from "zod";
import { createFilm, findAsset } from "../db/assets";
import { MAX_DESCRIPTION_LENGTH } from "./asset-rules";
import { type IngestContext, URL_MARGIN_SECONDS } from "./ingest";
import type { LlmImage, LlmMessage, LlmProvider } from "./llm";
import { CALLS, GRAPHICS_TIME_MS } from "./llm/limits";
import { lookAtGraphic } from "./llm/look";
import { askModel, type ModelRun, newRun } from "./llm/run";
import { presign } from "./r2";
import { DispatchError, dispatchJob } from "./worker";
import { waitForFile } from "./worker-file";

interface Owner {
  userId: string;
  projectId: string;
}

/** The worker draws one after the other, so this covers those before it. */
const DEADLINE_SECONDS = { stills: 300, film: 900 };
/** With less time left nothing new is started. */
const LEAST_MS = 45_000;
/** Three pictures with a side of 960. */
const MAX_FILE_BYTES = 12_000_000;
/** The worker refuses a longer word. */
const MAX_WORD_LENGTH = 64;

/** Must match GraphicResult in the worker's graphic/job.ts. */
const drawMs = z.int().min(0);
const ResultSchema = z.union([
  z.object({ ok: z.literal(true), drawMs, stills: z.array(z.string().min(1).max(5_000_000)).length(3), film: z.null() }),
  z.object({
    ok: z.literal(true), drawMs, stills: z.array(z.string()).length(0),
    film: z.object({ bytes: z.int().positive(), width: z.int().positive(), height: z.int().positive(), durationMs: z.int().positive() }),
  }),
  z.object({ ok: z.literal(false), drawMs, code: z.string().regex(/^[a-z_]{1,64}$/), problems: z.array(z.string().max(1_000)).max(20) }),
]);
type Result = z.infer<typeof ResultSchema>;

/** Must match graphicKeys in the worker's graphic/job.ts. A test compares them. */
export const graphicKeys = (projectId: string, jobId: string) => ({
  result: `derived/${projectId}/${jobId}/graphic.json`,
  film: `derived/${projectId}/${jobId}/graphic.webm`,
});

/** Notes what each graphic cost, also when it came to nothing. */
export interface GraphicRecords {
  asked: (run: ModelRun) => Promise<void>;
  drew: (latencyMs: number, errorCode: string | null) => Promise<void>;
}

/** Everything that the drawing gets to know. No time of the source is in it. */
function propsOf(edl: EdlV1, { scene, words, durationInFrames }: GeneratedPlan) {
  const write = (text: string) => (edl.style?.captions.uppercase ? text.toUpperCase() : text).slice(0, MAX_WORD_LENGTH);
  return { ...graphicLook(edl, scene.layout), durationInFrames, words: words.map((word) => ({ ...word, text: write(word.text) })) };
}

/** One job of the worker. Null if it did not answer in time. */
async function draw(
  { env, send = fetch }: IngestContext,
  { projectId }: Owner,
  job: { source: string; graphic: object; wantsFilm: boolean },
  endsAt: number,
  { drew }: GraphicRecords,
): Promise<{ jobId: string; result: Result } | null> {
  const seconds = Math.min(job.wantsFilm ? DEADLINE_SECONDS.film : DEADLINE_SECONDS.stills, Math.floor((endsAt - Date.now()) / 1_000));
  if (seconds * 1_000 < LEAST_MS) return null;
  const { source, graphic, wantsFilm } = job;
  const jobId = crypto.randomUUID();
  const keys = graphicKeys(projectId, jobId);
  const started = Date.now();
  const deadline = new Date(started + seconds * 1_000);
  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const put = (key: string, type: string) => presign(env, { method: "PUT", key, expiresInSeconds, headers: { "content-type": type, "if-none-match": "*" } });
  const [resultUrl, filmUrl, readUrl] = await Promise.all([
    put(keys.result, "application/json"),
    wantsFilm ? put(keys.film, "video/webm") : null,
    presign(env, { method: "GET", key: keys.result, expiresInSeconds }),
  ]);
  try {
    await dispatchJob(env, { kind: "graphic", jobId, deadline, input: { projectId, source, graphic, resultUrl, filmUrl } }, send);
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await drew(Date.now() - started, `graphic_${error.code}`);
    return null;
  }
  const result = await waitForFile(send, readUrl, ResultSchema, { endsAt: deadline.getTime(), maxBytes: MAX_FILE_BYTES });
  await drew(result?.drawMs ?? Date.now() - started, result === null ? "graphic_no_answer" : result.ok ? null : `graphic_${result.code}`);
  return result && { jobId, result };
}

/** What is said while the scene is on screen. */
function saysDuring(edl: EdlV1, { scene }: GeneratedPlan): string {
  const at = (id: string) => edl.words.findIndex((word) => word.id === id);
  const said = new Set(edl.words.slice(at(scene.firstWordId), at(scene.lastWordId) + 1).map(({ id }) => id));
  return placeWords(edl).filter(({ word }) => said.has(word.id)).map(({ word }) => word.text).join(" ");
}

/** Whether the film of one graphic is there and fits. */
async function makeOne(
  context: IngestContext,
  owner: Owner,
  { edl, planned, graphic, llm, endsAt }: { edl: EdlV1; planned: GeneratedPlan; graphic: Graphic; llm: LlmProvider; endsAt: number },
  run: ModelRun,
  records: GraphicRecords,
): Promise<boolean> {
  const { assetId, shows } = graphic;
  // Another process may have made it before it ended.
  const known = await findAsset(context.db, owner.userId, owner.projectId, { id: assetId });
  if (known) return known.status === "ready" && known.rawEtag === planned.timing;

  const props = propsOf(edl, planned);
  const says = saysDuring(edl, planned);
  const messages: LlmMessage[] = [{ role: "user", content: askForGraphic({ shows, says, plan: { ...planned, words: props.words }, meta: edl.meta, look: props }) }];
  const left = () => endsAt - Date.now();

  /** The code if its stills are fine, or what is wrong. Null if there is no point in going on. */
  const attempt = async (): Promise<{ source: string } | { problems: string[]; text: string } | null> => {
    if (left() < LEAST_MS) return null;
    let text = "";
    const { maxOutputTokens, timeoutMs } = CALLS.graphic;
    const answer = await askModel(
      llm,
      run,
      { step: "graphic", system: GRAPHIC_SYSTEM, messages: [...messages], maxOutputTokens, timeoutMs: Math.min(timeoutMs, left()) },
      (answered) => {
        const source = readGraphic((text = answered));
        return { source, isValid: source !== null };
      },
    );
    if (!answer.ok) return null;
    const { source } = answer.reading;
    if (source === null) return { problems: ['There is no complete code in it. Answer with {"code": "..."} and a default export.'], text };
    const drawn = await draw(context, owner, { source, graphic: props, wantsFilm: false }, endsAt, records);
    if (!drawn) return null;
    if (!drawn.result.ok) return { problems: drawn.result.problems, text };
    const stills = drawn.result.stills.map((base64): LlmImage => ({ type: "image/jpeg", base64 }));
    // Without eyes, or without an answer, what the worker checked has to do.
    const problems = (left() > LEAST_MS ? await lookAtGraphic(llm, run, { shows, says }, stills, left()) : null) ?? [];
    return problems.length > 0 ? { problems, text } : { source };
  };

  let made = await attempt();
  if (made && "problems" in made) {
    run.repairs = 1;
    messages.push({ role: "assistant", content: made.text || "{}" }, { role: "user", content: askToFixGraphic(made.problems) });
    made = await attempt();
  }
  if (!made || "problems" in made) return false;
  const filmed = await draw(context, owner, { source: made.source, graphic: props, wantsFilm: true }, endsAt, records);
  if (!filmed?.result.ok || filmed.result.film === null) return false;
  const { film } = filmed.result;
  return createFilm(context.db, {
    ...owner, ...film, id: assetId, jobId: filmed.jobId, key: graphicKeys(owner.projectId, filmed.jobId).film, timing: planned.timing,
    description: shows.slice(0, MAX_DESCRIPTION_LENGTH),
  });
}

/** The plan with its films, or with what stands in for them. All at once: a video has four at most. Never fails. */
export async function makeGraphics(
  context: IngestContext,
  owner: Owner,
  { plan, edl, llm }: { plan: Plan; edl: EdlV1; llm: LlmProvider },
  records: GraphicRecords,
): Promise<Plan> {
  const { graphics, ...rest } = plan;
  if (!graphics) return plan;
  const endsAt = Date.now() + GRAPHICS_TIME_MS;
  const timings = new Map<string, string>();
  await Promise.all(
    generatedPlans(edl).map(async (planned) => {
      const graphic = findGraphic(graphics, planned.element.assetId);
      if (!graphic) return;
      const run = newRun();
      try {
        if (await makeOne(context, owner, { edl, planned, graphic, llm, endsAt }, run, records)) timings.set(graphic.assetId, planned.timing);
      } catch (error) {
        // The message can hold a signed address or a prompt.
        console.warn(`graphic failed: ${error instanceof Error ? error.name : "unknown"}`);
      } finally {
        await records.asked(run);
      }
    }),
  );
  const groups = graphics.reduce<Group[]>((all, { assetId }) => all.map((group) => settleGraphic(group, assetId, timings.get(assetId) ?? null)), plan.groups);
  const drawn = graphics.filter(({ assetId }) => timings.has(assetId));
  return { ...rest, groups, ...(drawn.length > 0 ? { graphics: drawn } : {}) };
}
