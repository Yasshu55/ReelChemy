// Finds the clips that a plan asks for, and has the worker fetch them
// (SPEC.md §6.8). The model only names what to look for and picks a still. A
// clip that cannot be had is left out, and its scene with it.
import { type Footage, type Group, sceneOf } from "@reelchemy/editorial";
import { assetIdsOf, type EdlV1 } from "@reelchemy/edl";
import { createStock, finishAsset, listAssets } from "../db/assets";
import { ASSET_DEADLINE_SECONDS, pictureKey } from "./assets";
import { isMusicType, MAX_DESCRIPTION_LENGTH } from "./asset-rules";
import { type IngestContext, URL_MARGIN_SECONDS } from "./ingest";
import type { LlmImage, LlmProvider } from "./llm";
import { pickClips } from "./llm/look";
import type { ModelRun } from "./llm/run";
import { presign } from "./r2";
import { MAX_OPTIONS, readStill, searchCoverr, searchWikimedia, type StockFile } from "./stock";
import { DispatchError, dispatchJob } from "./worker";

interface Owner {
  userId: string;
  projectId: string;
}

const CLIPS_PER_QUESTION = 6;
const POLL_MS = 1_500;
const CACHE_MS = 60 * 60 * 1_000;
const MAX_CACHED = 200;
/** Coverr allows 50 searches an hour, so an answer is kept for a while. */
const cache = new Map<string, { until: number; files: StockFile[] }>();

async function search({ env, send = fetch }: IngestContext, { search: words, named }: Footage): Promise<StockFile[]> {
  const key = `${named} ${words.toLowerCase()}`;
  const kept = cache.get(key);
  if (kept && kept.until > Date.now()) return kept.files;
  const fromCoverr = async () => {
    if (!env.COVERR_API_KEY) return [];
    const exact = await searchCoverr(send, env.COVERR_API_KEY, words);
    const broader = words.split(/\s+/).slice(0, 2).join(" ");
    if (exact.length >= MAX_OPTIONS || broader.length >= words.length) return exact;
    // Few clips match every word. The model sees them all and may take none.
    const more = await searchCoverr(send, env.COVERR_API_KEY, broader);
    return [...exact, ...more.filter(({ fileUrl }) => !exact.some((file) => file.fileUrl === fileUrl))].slice(0, MAX_OPTIONS + 1);
  };
  // Coverr has no certain people or places, and Wikimedia has few moving clips.
  const files = named ? await searchWikimedia(send, words) : await fromCoverr();
  const found = files.length > 0 || named ? files : await searchWikimedia(send, words);
  if (found.length > 0) {
    if (cache.size >= MAX_CACHED) cache.clear();
    cache.set(key, { until: Date.now() + CACHE_MS, files: found });
  }
  return found;
}

/** What the speaker says while a clip is on screen. */
function saysDuring(edl: EdlV1, groups: readonly Group[], assetId: string): string {
  const scene = groups.map((group) => sceneOf(group)).find((one) => one?.elements.some((element) => assetIdsOf(element).includes(assetId)));
  if (!scene) return "";
  const [first, last] = [scene.firstWordId, scene.lastWordId].map((id) => edl.words.findIndex((word) => word.id === id)) as [number, number];
  return edl.words.slice(first, last + 1).filter((word) => !word.deleted).map(({ text }) => text).join(" ");
}

/** The best file for each clip, among those whose still could be seen. */
async function choose(
  context: IngestContext,
  footage: readonly Footage[],
  { llm, run, says }: { llm: LlmProvider; run: ModelRun; says: (assetId: string) => string },
): Promise<{ wanted: Footage; file: StockFile }[]> {
  const { send = fetch } = context;
  const found = await Promise.all(
    footage.map(async (wanted) => {
      const files = await search(context, wanted);
      const options = await Promise.all(files.map(async (file) => ({ file, still: await readStill(send, file.stillUrl) })));
      return { wanted, options: options.flatMap(({ file, still }) => (still ? [{ file, still }] : [])) };
    }),
  );
  const clips = found.filter(({ options }) => options.length > 0);
  if (clips.length === 0) return [];
  // One question holds the stills of a few clips only.
  const rounds = Array.from({ length: Math.ceil(clips.length / CLIPS_PER_QUESTION) }, (_, round) =>
    clips.slice(round * CLIPS_PER_QUESTION, (round + 1) * CLIPS_PER_QUESTION),
  );
  const answers = await Promise.all(
    rounds.map(async (some) => {
      const stills: LlmImage[] = some.flatMap(({ options }) => options.map(({ still }) => still));
      const picks = await pickClips(
        llm,
        run,
        some.map(({ wanted, options }) => ({ says: says(wanted.assetId), search: wanted.search, options: options.map(({ file }) => file.title) })),
        stills,
      );
      // Without an answer the library's own order counts.
      return some.map((_, index) => (picks ? picks[index] : 0));
    }),
  );
  const picks = answers.flat();
  const used = new Set<string>();
  return clips.flatMap(({ wanted, options }, index) => {
    const pick = picks[index];
    const file = pick === null || pick === undefined ? undefined : options[pick]?.file;
    // The same clip twice looks like a mistake.
    if (!file || used.has(file.fileUrl)) return [];
    used.add(file.fileUrl);
    return [{ wanted, file }];
  });
}

/** Notes the file and starts the job that prepares it. */
async function fetchFile({ env, db, send = fetch }: IngestContext, { userId, projectId }: Owner, wanted: Footage, file: StockFile) {
  const { contentType, fileUrl, pageUrl, credit } = file;
  const jobId = crypto.randomUUID();
  const started = Date.now();
  const deadline = new Date(started + ASSET_DEADLINE_SECONDS * 1_000);
  const isNew = await createStock(db, {
    id: wanted.assetId, userId, projectId, jobId, deadline, contentType, fileUrl, credit, sourceUrl: pageUrl,
    description: wanted.search.slice(0, MAX_DESCRIPTION_LENGTH),
  });
  if (!isNew) return;
  const outputUrl = await presign(env, {
    method: "PUT",
    key: pictureKey(projectId, jobId, contentType),
    expiresInSeconds: ASSET_DEADLINE_SECONDS + URL_MARGIN_SECONDS,
    headers: { "content-type": contentType, "if-none-match": "*" },
  });
  try {
    await dispatchJob(
      env,
      { kind: "asset", jobId, deadline, input: { projectId, assetId: wanted.assetId, contentType, stockUrl: fileUrl, outputUrl } },
      send,
    );
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishAsset(db, jobId, Date.now() - started, { errorCode: `asset_${error.code}` });
  }
}

/** Starts to fetch every clip of a plan that a library has. */
export async function startFootage(
  context: IngestContext,
  owner: Owner,
  { groups, footage, edl, llm, run }: { groups: readonly Group[]; footage: readonly Footage[]; edl: EdlV1; llm: LlmProvider; run: ModelRun },
): Promise<void> {
  const chosen = await choose(context, footage, { llm, run, says: (assetId) => saysDuring(edl, groups, assetId) });
  await Promise.all(chosen.map(({ wanted, file }) => fetchFile(context, owner, wanted, file)));
}

/** Waits until nothing is being prepared any more, but not forever. */
export async function waitForAssets({ db }: Pick<IngestContext, "db">, { userId, projectId }: Owner, timeoutMs: number) {
  const endsAt = Date.now() + timeoutMs;
  for (;;) {
    const assets = await listAssets(db, userId, projectId);
    if (Date.now() >= endsAt || !assets.some(({ status, hiddenAt, contentType }) => status === "processing" && !hiddenAt && !isMusicType(contentType))) return assets;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}
