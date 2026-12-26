// Finds photos and videos in Wikimedia Commons (SPEC.md §6.8). Search words come
// from a model, so they travel only as one encoded parameter and without the
// signs that steer a search. The files come only from the hosts below, which
// the worker checks again.
import { z } from "zod";
import type { Commons } from "./commons";
import { count, log, seconds } from "./log";
import { creditFor, EXT_FIELDS, ExtMetadataSchema, plain } from "./licence";

/** Shown to the model for one clip. */
export const MAX_OPTIONS = 4;
/** Small files and other types fall out, so more are asked for. */
const RESULTS = "30";
const MAX_STILL_BYTES = 350_000;
/** What the worker takes at most. */
const MAX_CLIP_BYTES = 150_000_000;
/** The shorter side of a video. Below the first it looks blurred, and above the second nothing is gained. */
const MIN_VIDEO_SIDE = 480;
const GOOD_VIDEO_SIDE = 720;
const MIN_PHOTO_SIDE = 800;
const MIN_SECONDS = 1.5;
/** Sizes that Wikimedia keeps ready. */
const [PHOTO_WIDTH, STILL_WIDTH] = [1_280, 500];

/** Must match STOCK_HOSTS in the worker's clip.ts. A test compares them. */
export const STOCK_HOSTS = ["upload.wikimedia.org", "thumb.wikimedia.org"];

const isAllowed = (address: string) => {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && url.protocol === "https:" && STOCK_HOSTS.includes(url.host);
};
const address = z.string().max(2_000).refine(isAllowed);

export const StockFileSchema = z.object({
  title: z.string(),
  /** Of the file that the worker makes. */
  contentType: z.enum(["video/mp4", "image/jpeg", "image/png"]),
  fileUrl: address,
  /** A small picture of it. That of a video is from its middle. */
  stillUrl: address,
  /** Where a person can see it, with its author and licence. */
  pageUrl: z.string().startsWith("https://commons.wikimedia.org/").max(2_000),
  credit: z.string().min(1).max(300),
});
export type StockFile = z.infer<typeof StockFileSchema>;

const InfoSchema = z.object({
  mime: z.string(),
  url: z.string(),
  size: z.number().catch(0),
  width: z.number().catch(0),
  height: z.number().catch(0),
  duration: z.number().optional().catch(undefined),
  thumburl: z.string().optional(),
  descriptionurl: z.string(),
  extmetadata: ExtMetadataSchema.optional().catch(undefined),
  derivatives: z
    .array(z.object({ src: z.string(), type: z.string(), width: z.coerce.number(), height: z.coerce.number(), bandwidth: z.coerce.number() }).nullable().catch(null))
    .catch([]),
});
type Info = z.infer<typeof InfoSchema>;
const infos = z.array(InfoSchema.nullable().catch(null)).optional().catch(undefined);
/** Without a match the answer has no `query`. */
const AnswerSchema = z.object({
  batchcomplete: z.boolean().optional(),
  query: z.object({ pages: z.array(z.object({ title: z.string(), index: z.number().catch(99), imageinfo: infos, videoinfo: infos })) }).optional(),
});

/** The smallest file that is still sharp. Wikimedia makes several of each video. */
function videoFile({ mime, url, size, width, height, duration = 0, derivatives }: Info): string | null {
  const isOpen = ["video/webm", "video/ogg", "application/ogg"].includes(mime);
  const files = [
    ...(isOpen ? [{ src: url, side: Math.min(width, height), bytes: size }] : []),
    ...derivatives.flatMap((one) =>
      one && /^video\/webm\b/.test(one.type) ? [{ src: one.src, side: Math.min(one.width, one.height), bytes: (one.bandwidth * duration) / 8 }] : [],
    ),
  ].filter(({ src, side, bytes }) => isAllowed(src) && side >= MIN_VIDEO_SIDE && bytes > 0 && bytes <= MAX_CLIP_BYTES);
  files.sort((a, b) => a.side - b.side || a.bytes - b.bytes);
  return (files.find(({ side }) => side >= GOOD_VIDEO_SIDE) ?? files.at(-1))?.src ?? null;
}

/**
 * The address of a small copy. A photo that is not wider than PHOTO_WIDTH comes
 * as the original, which is often too large to show to the model.
 */
function smallPicture(picture: string, width: number): string {
  const small = picture.replace(`/${PHOTO_WIDTH}px-`, `/${STILL_WIDTH}px-`);
  if (small !== picture || width <= STILL_WIDTH) return small;
  return picture.replace(/^(https:\/\/upload\.wikimedia\.org\/wikipedia\/commons)(\/[\da-f]\/[\da-f]{2}\/)([^/?]+)$/, `$1/thumb$2$3/${STILL_WIDTH}px-$3`);
}

function readFile(title: string, info: Info, kind: "video" | "photo"): StockFile | null {
  const { mime, width, height, duration = 0, thumburl, descriptionurl, extmetadata } = info;
  if (!thumburl) return null;
  const isVideo = kind === "video";
  if (isVideo ? duration < MIN_SECONDS : (mime !== "image/jpeg" && mime !== "image/png") || Math.max(width, height) < MIN_PHOTO_SIDE) return null;
  const file = {
    title: plain(title.replace(/^File:/, ""), 120),
    contentType: isVideo ? "video/mp4" : mime,
    fileUrl: isVideo ? videoFile(info) : thumburl,
    stillUrl: isVideo ? thumburl : smallPicture(thumburl, width),
    pageUrl: descriptionurl,
    credit: creditFor(extmetadata),
  };
  return StockFileSchema.safeParse(file).data ?? null;
}

/** Leaves letters, digits and apostrophes. In small letters "OR" is a word, not a command. */
export const searchWords = (search: string) => search.toLowerCase().replace(/[^\p{L}\p{M}\p{N}'’]+/gu, " ").trim();

/** Null if Wikimedia gave no answer. An empty list is one. */
async function searchFiles(commons: Commons, words: string, kind: "video" | "photo"): Promise<StockFile[] | null> {
  const startedAt = Date.now();
  log("wikimedia", `searching ${kind}s`);
  const [prop, prefix] = kind === "video" ? ["videoinfo", "vi"] : ["imageinfo", "ii"];
  const answer = AnswerSchema.safeParse(
    await commons.query({
      generator: "search",
      gsrsearch: `${words} filetype:${kind === "video" ? "video" : "bitmap"}`,
      gsrnamespace: "6",
      gsrlimit: RESULTS,
      prop,
      [`${prefix}prop`]: `url|size|mime|extmetadata${kind === "video" ? "|derivatives" : ""}`,
      [`${prefix}extmetadatafilter`]: EXT_FIELDS,
      [`${prefix}urlwidth`]: String(kind === "video" ? STILL_WIDTH : PHOTO_WIDTH),
    }),
  ).data;
  // Without either field it is something else than an answer to a search.
  if (!answer || (!answer.query && !answer.batchcomplete)) {
    log("wikimedia", "no usable answer");
    return null;
  }
  const pages = answer.query?.pages ?? [];
  const files = pages
    .sort((a, b) => a.index - b.index)
    .flatMap(({ title, imageinfo, videoinfo }) => {
      const info = (kind === "video" ? videoinfo : imageinfo)?.[0];
      const file = info ? readFile(title, info, kind) : null;
      return file ? [file] : [];
    });
  log("wikimedia", `answered in ${seconds(Date.now() - startedAt)}: ${count(pages.length, kind)}, ${files.length} of a type and size that can be used`);
  return files;
}

/**
 * Moving clips first, and photos where they are missing. For a certain person,
 * place or thing it is the other way round. Null if Wikimedia gave no answer.
 */
export async function searchCommons(commons: Commons, search: string, named: boolean): Promise<StockFile[] | null> {
  const words = searchWords(search);
  if (!words) return [];
  const broader = words.split(" ").slice(0, 2).join(" ");
  const found: StockFile[] = [];
  // Few files match every word. The model sees them all and may take none. A
  // name must not get shorter, because then it is somebody else's.
  for (const text of named || broader === words ? [words] : [words, broader]) {
    for (const kind of named ? (["photo", "video"] as const) : (["video", "photo"] as const)) {
      const files = await searchFiles(commons, text, kind);
      if (!files) return found.length > 0 ? found : null;
      found.push(...files.filter(({ fileUrl }) => !found.some((one) => one.fileUrl === fileUrl)).slice(0, MAX_OPTIONS - found.length));
      if (found.length >= MAX_OPTIONS) return found;
    }
    if (found.length > 0) return found;
  }
  return found;
}

/** A still for the model to look at, or null. */
export async function readStill(commons: Commons, address: string): Promise<{ type: "image/png" | "image/jpeg"; base64: string } | null> {
  const response = await commons.file(address);
  if (!response) return null;
  try {
    const type = response.headers.get("content-type")?.split(";")[0];
    if ((type !== "image/jpeg" && type !== "image/png") || Number(response.headers.get("content-length") ?? 0) > MAX_STILL_BYTES) {
      await response.body?.cancel();
      return null;
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length > MAX_STILL_BYTES ? null : { type, base64: bytes.toString("base64") };
  } catch {
    // A video without this clip is still a video.
    return null;
  }
}
