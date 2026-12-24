// Finds clips and photos in public libraries (SPEC.md §6.8). Search words come
// from a model, so they travel only as one encoded parameter. The files come
// only from the hosts below, which the worker checks again.
import { z } from "zod";

const TIMEOUT_MS = 12_000;
/** Asked for in one search, and shown to the model. */
export const MAX_OPTIONS = 4;
const MAX_STILL_BYTES = 350_000;
/** Names the kind of program and nobody in person. */
const HEADERS = { "user-agent": "video-editor/1.0" };

const COVERR = "https://api.coverr.co/videos";
const WIKIPEDIA = "https://en.wikipedia.org/w/api.php";
const COMMONS = "https://commons.wikimedia.org/w/api.php";
/** Must match STOCK_HOSTS in the worker's clip.ts. A test compares them. */
export const STOCK_HOSTS = ["cdn.coverr.co", "upload.wikimedia.org", "thumb.wikimedia.org"];

export interface StockFile {
  title: string;
  contentType: "video/mp4" | "image/jpeg" | "image/png";
  fileUrl: string;
  /** A small picture of it. */
  stillUrl: string;
  /** Where a person can see it, and who made it. */
  pageUrl: string;
  credit: string;
}

const isAllowed = (address: string) => {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && url.protocol === "https:" && STOCK_HOSTS.includes(url.host);
};

async function readApi<T>(send: typeof fetch, address: string, query: Record<string, string>, schema: z.ZodType<T>, headers = {}): Promise<T | null> {
  try {
    const response = await send(`${address}?${new URLSearchParams(query)}`, {
      headers: { ...HEADERS, ...headers },
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200) {
      await response.body?.cancel();
      return null;
    }
    return schema.safeParse(await response.json()).data ?? null;
  } catch {
    // A video without this clip is still a video.
    return null;
  }
}

const CoverrSchema = z.object({
  hits: z.array(
    z.object({
      id: z.string().regex(/^[\w-]{1,40}$/),
      title: z.string(),
      duration: z.coerce.number(),
      thumbnail: z.string(),
      urls: z.object({ mp4_download: z.string() }),
    }),
  ),
});

/** Free clips that a camera made. */
export async function searchCoverr(send: typeof fetch, key: string, search: string): Promise<StockFile[]> {
  const found = await readApi(
    send,
    COVERR,
    { query: search, page_size: String(MAX_OPTIONS), urls: "true", filter: "is_premium:false,is_ai_generated:false" },
    CoverrSchema,
    { authorization: `Bearer ${key}` },
  );
  return (found?.hits ?? [])
    .filter(({ duration }) => duration >= 1.5)
    .map(({ id, title, thumbnail, urls }) => ({
      title: title.trim().slice(0, 120),
      contentType: "video/mp4" as const,
      fileUrl: urls.mp4_download,
      stillUrl: thumbnail,
      pageUrl: `https://coverr.co/videos/${id}`,
      credit: "Videos by Coverr (coverr.co)",
    }))
    .filter(({ fileUrl, stillUrl }) => isAllowed(fileUrl) && isAllowed(stillUrl));
}

const ArticlesSchema = z.object({
  query: z.object({ pages: z.array(z.object({ index: z.number().catch(99), pageimage: z.string().optional() })) }).optional(),
});
const text = z.object({ value: z.coerce.string() }).optional().catch(undefined);
const FilesSchema = z.object({
  query: z
    .object({
      pages: z.array(
        z.object({
          title: z.string(),
          imageinfo: z
            .array(
              z.object({
                mime: z.string(),
                thumburl: z.string().optional(),
                descriptionurl: z.string(),
                extmetadata: z.object({ LicenseShortName: text, Artist: text }).optional(),
              }),
            )
            .min(1),
        }),
      ),
    })
    .optional(),
});
/** Licenses without a condition for the finished video. "CC BY-SA" has one. */
const isFree = (license: string) => /^(public domain|pd\b|cc0|cc by \d)/i.test(license);

/** The pictures of the best matching articles, for a certain person, place or thing. */
export async function searchWikimedia(send: typeof fetch, search: string): Promise<StockFile[]> {
  const shared = { action: "query", format: "json", formatversion: "2" };
  const articles = await readApi(
    send,
    WIKIPEDIA,
    { ...shared, generator: "search", gsrsearch: search, gsrlimit: String(MAX_OPTIONS), prop: "pageimages", piprop: "name", pilicense: "free" },
    ArticlesSchema,
  );
  const names = (articles?.query?.pages ?? []).sort((a, b) => a.index - b.index).flatMap(({ pageimage }) => pageimage ?? []);
  if (names.length === 0) return [];
  const files = await readApi(
    send,
    COMMONS,
    {
      ...shared,
      titles: [...new Set(names)].map((name) => `File:${name}`).join("|"),
      prop: "imageinfo",
      iiprop: "url|mime|extmetadata",
      iiextmetadatafilter: "LicenseShortName|Artist",
      iiurlwidth: "1280",
    },
    FilesSchema,
  );
  const found = (files?.query?.pages ?? []).flatMap(({ title, imageinfo }): StockFile[] => {
    const { mime, thumburl, descriptionurl, extmetadata } = imageinfo[0]!;
    const license = extmetadata?.LicenseShortName?.value ?? "";
    if ((mime !== "image/jpeg" && mime !== "image/png") || !thumburl || !isFree(license) || !isAllowed(thumburl)) return [];
    const artist = (extmetadata?.Artist?.value ?? "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
    return [
      {
        title: title.replace(/^File:/, "").slice(0, 120),
        contentType: mime,
        fileUrl: thumburl,
        // One of the sizes that Wikimedia keeps ready.
        stillUrl: thumburl.replace("/1280px-", "/500px-"),
        pageUrl: descriptionurl,
        credit: `${artist || "Unknown"}, ${license}, via Wikimedia Commons`,
      },
    ];
  });
  // Commons answers in an order of its own.
  const place = ({ title }: StockFile) => names.findIndex((name) => name.replaceAll("_", " ") === title);
  return found.sort((a, b) => place(a) - place(b));
}

/** A still for the model to look at, or null. */
export async function readStill(send: typeof fetch, address: string): Promise<{ type: "image/png" | "image/jpeg"; base64: string } | null> {
  try {
    const response = await send(address, { headers: HEADERS, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const type = response.headers.get("content-type")?.split(";")[0];
    if (response.status !== 200 || (type !== "image/jpeg" && type !== "image/png")) {
      await response.body?.cancel();
      return null;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > MAX_STILL_BYTES ? null : { type, base64: bytes.toString("base64") };
  } catch {
    return null;
  }
}
