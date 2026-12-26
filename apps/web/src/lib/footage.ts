// Finds the clips that a plan asks for, and has the worker fetch them
// (SPEC.md §6.8). The model only names what to look for and picks a still. A
// clip that cannot be had is left out, and its scene with it.
import { createHash } from "node:crypto";
import { type Footage, type Group, sceneOf } from "@reelchemy/editorial";
import { assetIdsOf, type EdlV1 } from "@reelchemy/edl";
import { z } from "zod";
import { createStock, finishAsset, isProcessing, listAssets } from "../db/assets";
import { findSearch, saveSearch } from "../db/searches";
import { ASSET_DEADLINE_SECONDS, pictureKey } from "./assets";
import { isMusicType, MAX_DESCRIPTION_LENGTH } from "./asset-rules";
import { type Commons, openCommons, userAgent } from "./commons";
import { type IngestContext, URL_MARGIN_SECONDS } from "./ingest";
import type { LlmImage, LlmProvider } from "./llm";
import { count, log } from "./log";
import { pickClips } from "./llm/look";
import type { ModelRun } from "./llm/run";
import { presign } from "./r2";
import { readStill, searchCommons, searchWords, type StockFile, StockFileSchema } from "./stock";
import { DispatchError, dispatchJob } from "./worker";

interface Owner {
  userId: string;
  projectId: string;
}

const CLIPS_PER_QUESTION = 6;
const POLL_MS = 1_500;
/** For all searches and stills of one edit, with every wait between them. */
const SEARCH_MS = 150_000;
const KEEP_MS = 24 * 60 * 60 * 1_000;
/** Changes when an answer is read in another way, so that older ones are not used. */
const ANSWERS = "commons-1";

async function search(db: IngestContext["db"], commons: Commons, { search: words, named }: Footage): Promise<StockFile[]> {
  const key = createHash("sha256").update(JSON.stringify([ANSWERS, named, searchWords(words)])).digest("hex");
  const kept = z.array(StockFileSchema).safeParse(await findSearch(db, key)).data;
  if (kept) {
    log("wikimedia", `${count(kept.length, "result")} from the cache of the last 24 hours`);
    return kept;
  }
  const found = await searchCommons(commons, words, named);
  // No answer is not kept, so that the next edit asks again.
  if (found) await saveSearch(db, key, found, new Date(Date.now() + KEEP_MS));
  return found ?? [];
}

const pause = () => new Promise((resolve) => setTimeout(resolve, POLL_MS));

/** What the speaker says while a clip is on screen. */
function saysDuring(edl: EdlV1, groups: readonly Group[], assetId: string): string {
  const scene = groups.map((group) => sceneOf(group)).find((one) => one?.elements.some((element) => assetIdsOf(element).includes(assetId)));
  if (!scene) return "";
  const [first, last] = [scene.firstWordId, scene.lastWordId].map((id) => edl.words.findIndex((word) => word.id === id)) as [number, number];
  return edl.words.slice(first, last + 1).filter((word) => !word.deleted).map(({ text }) => text).join(" ");
}

export interface Found {
  wanted: Footage;
  file: StockFile;
}

/** The best file for each clip of a plan, among those whose still could be seen. */
export async function findFootage(
  { env, db, send }: IngestContext,
  { groups, footage, edl, llm, run }: { groups: readonly Group[]; footage: readonly Footage[]; edl: EdlV1; llm: LlmProvider; run: ModelRun },
): Promise<Found[]> {
  if (!env.WIKIMEDIA_CONTACT) {
    log("wikimedia", "not asked, because WIKIMEDIA_CONTACT is not set");
    return [];
  }
  log("wikimedia", `looking for ${count(footage.length, "clip")}`);
  const commons = openCommons({ contact: env.WIKIMEDIA_CONTACT, until: Date.now() + SEARCH_MS, ...(send ? { send } : {}) });
  const clips: { wanted: Footage; options: { file: StockFile; still: LlmImage }[] }[] = [];
  // One after another, as Wikimedia asks.
  for (const wanted of footage) {
    const options: { file: StockFile; still: LlmImage }[] = [];
    for (const file of await search(db, commons, wanted)) {
      const still = await readStill(commons, file.stillUrl);
      if (still) options.push({ file, still });
    }
    if (options.length > 0) clips.push({ wanted, options });
  }
  if (clips.length === 0) {
    log("wikimedia", "found nothing to use");
    return [];
  }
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
        some.map(({ wanted, options }) => ({ says: saysDuring(edl, groups, wanted.assetId), search: wanted.search, options: options.map(({ file }) => file.title) })),
        stills,
      );
      // Without an answer the library's own order counts.
      return some.map((_, index) => (picks ? picks[index] : 0));
    }),
  );
  const picks = answers.flat();
  const used = new Set<string>();
  const found = clips.flatMap(({ wanted, options }, index) => {
    const pick = picks[index];
    const file = pick === null || pick === undefined ? undefined : options[pick]?.file;
    // The same clip twice looks like a mistake.
    if (!file || used.has(file.fileUrl)) return [];
    used.add(file.fileUrl);
    return [{ wanted, file }];
  });
  log("wikimedia", `the AI chose ${found.length} of ${count(footage.length, "clip")}`);
  return found;
}

/** Notes the file and starts the job that prepares it. */
async function fetchFile({ env, db, send = fetch }: IngestContext, { userId, projectId }: Owner, { wanted, file }: Found, contact: string) {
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
      { kind: "asset", jobId, deadline, input: { projectId, assetId: wanted.assetId, contentType, stockUrl: fileUrl, userAgent: userAgent(contact), outputUrl } },
      send,
    );
  } catch (error) {
    if (!(error instanceof DispatchError)) throw error;
    await finishAsset(db, jobId, Date.now() - started, { errorCode: `asset_${error.code}` });
  }
}

/**
 * Has the worker fetch the files one after another, as Wikimedia asks, and waits
 * for them. What is not started before the time is over is left out.
 */
export async function fetchFootage(context: IngestContext, owner: Owner, found: readonly Found[], timeoutMs: number): Promise<void> {
  const { env: { WIKIMEDIA_CONTACT: contact }, db } = context;
  if (!contact) return;
  const endsAt = Date.now() + timeoutMs;
  for (const next of found) {
    if (Date.now() >= endsAt) return;
    await fetchFile(context, owner, next, contact);
    while (Date.now() < endsAt && (await isProcessing(db, next.wanted.assetId))) await pause();
  }
}

/** Waits until nothing is being prepared any more, but not forever. */
export async function waitForAssets({ db }: Pick<IngestContext, "db">, { userId, projectId }: Owner, timeoutMs: number) {
  const endsAt = Date.now() + timeoutMs;
  for (;;) {
    const assets = await listAssets(db, userId, projectId);
    if (Date.now() >= endsAt || !assets.some(({ status, hiddenAt, contentType }) => status === "processing" && !hiddenAt && !isMusicType(contentType))) return assets;
    await pause();
  }
}
