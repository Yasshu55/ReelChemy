// The stills of a style's reference, for the check that compares an edit with
// it (SPEC.md §7.8). Only the model sees them. They are never drawn.
import type { Db } from "../db/client";
import { findReadyStyle } from "../db/user-styles";
import { rowOfStyle } from "@reelchemy/edl";
import type { LlmImage } from "./llm/types";
import { presign, type R2Settings } from "./r2";
import { themeStillsKey } from "./style-stills";
import { readPictures } from "./stills";

const MOST = 6;
/** A still of 960 pixels has about 100 KB. */
const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 15_000;
const URL_SECONDS = 300;

/** None if the style has no stills, or if storage does not answer. The check then works without. */
export async function readReferences({ env, db, send = fetch }: { env: R2Settings; db: Db; send?: typeof fetch }, userId: string, styleId: string | undefined): Promise<LlmImage[]> {
  if (styleId === undefined) return [];
  try {
    const sign = (key: string) => presign(env, { method: "GET", key, expiresInSeconds: URL_SECONDS });
    if (rowOfStyle(styleId) === null) return ((await readPictures(send, await sign(themeStillsKey(styleId)))) ?? []).slice(0, MOST);
    const keys = (await findReadyStyle(db, userId, styleId))?.stillKeys ?? [];
    const stills = await Promise.all(
      keys.slice(0, MOST).map(async (key): Promise<LlmImage[]> => {
        const response = await send(await sign(key), { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
        const isGood = response.status === 200 && Number(response.headers.get("content-length") ?? 0) <= MAX_BYTES;
        if (!isGood) return (await response.body?.cancel(), []);
        return [{ type: "image/jpeg", base64: Buffer.from(await response.arrayBuffer()).toString("base64") }];
      }),
    );
    return stills.flat();
  } catch (error) {
    // The message could hold a signed URL.
    console.warn(`the stills of a reference were not read (${error instanceof Error ? error.name : "unknown"})`);
    return [];
  }
}
