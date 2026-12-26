// The pictures that a plan may use, and what a model saw in them (SPEC.md §7.8).
import type { PlanImage } from "@reelchemy/editorial";
import { type Asset, saveSeen } from "../db/assets";
import { isMusicType } from "./asset-rules";
import type { IngestContext } from "./ingest";
import type { LlmImage, LlmProvider } from "./llm";
import { lookAtPicture } from "./llm/look";
import { type ModelRun, newRun } from "./llm/run";
import { presign } from "./r2";

/** Models refuse a picture of over 5 MB, and as text it grows by a third. */
const MAX_LOOK_BYTES = 3_700_000;
const DOWNLOAD_TIMEOUT_MS = 20_000;

/** Those that are finished and that the user did not remove. A film that was drawn for one scene fits no other. */
export function planImagesOf(assets: readonly Asset[]): PlanImage[] {
  return assets.flatMap(({ id, description, status, hiddenAt, width, height, seenJson, origin }) =>
    status === "ready" && origin !== "generated" && !hiddenAt && width && height
      ? [{ id, description, width, height, seen: seenJson, isStock: origin === "stock" }]
      : [],
  );
}

async function download({ env, send = fetch }: IngestContext, key: string): Promise<string | null> {
  try {
    const url = await presign(env, { method: "GET", key, expiresInSeconds: 60 });
    const response = await send(url, { redirect: "manual", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    return Buffer.from(await response.arrayBuffer()).toString("base64");
  } catch {
    // The original error can contain the signed URL.
    return null;
  }
}

/**
 * Shows each new picture of the user to the model, once. One that cannot be
 * looked at can still be shown in the video, but nothing in it can be marked.
 */
export async function lookAtPictures(
  context: IngestContext,
  assets: readonly Asset[],
  llm: LlmProvider,
): Promise<{ assets: Asset[]; run: ModelRun }> {
  const run = newRun();
  const looked = await Promise.all(
    assets.map(async (asset): Promise<Asset> => {
      const { origin, status, hiddenAt, seenJson, normalizedKey, normalizedBytes, contentType, userId, id } = asset;
      const isNew = origin === "upload" && status === "ready" && !hiddenAt && !seenJson && normalizedKey;
      if (!llm.canSee || !isNew || contentType === "video/mp4" || contentType === "video/webm" || isMusicType(contentType) || (normalizedBytes ?? 0) > MAX_LOOK_BYTES) return asset;
      const base64 = await download(context, normalizedKey);
      const image: LlmImage | null = base64 === null ? null : { type: contentType, base64 };
      const seen = image && (await lookAtPicture(llm, run, image, asset.description));
      if (!seen) return asset;
      await saveSeen(context.db, { userId, id }, seen);
      return { ...asset, seenJson: seen };
    }),
  );
  return { assets: looked, run };
}
