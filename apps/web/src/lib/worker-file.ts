// Waits for the one JSON file that some jobs of the worker leave behind. They
// have no callback.
import type { z } from "zod";

const POLL_MS = 2_500;
const DOWNLOAD_TIMEOUT_MS = 30_000;

/** Null if it is not there in time, or holds something else. */
export async function waitForFile<T>(
  send: typeof fetch,
  url: string,
  schema: z.ZodType<T>,
  { endsAt, maxBytes }: { endsAt: number; maxBytes: number },
): Promise<T | null> {
  while (Date.now() < endsAt) {
    const file = await readStored(send, url, schema, maxBytes);
    if (file !== "missing") return file;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

/** Null if the file is there and is too large or holds something else. */
export async function readStored<T>(send: typeof fetch, url: string, schema: z.ZodType<T>, maxBytes: number): Promise<T | null | "missing"> {
  try {
    const response = await send(url, { redirect: "manual", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (response.status !== 200 || Number(response.headers.get("content-length") ?? 0) > maxBytes) {
      await response.body?.cancel();
      return response.status === 200 ? null : "missing";
    }
    const text = await response.text();
    try {
      return schema.safeParse(JSON.parse(text)).data ?? null;
    } catch {
      return null;
    }
  } catch {
    // A lost connection. The original error can contain the signed URL.
    return "missing";
  }
}
