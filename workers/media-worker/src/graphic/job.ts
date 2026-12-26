// Checks and draws the motion graphics that a model wrote (SPEC.md §7.10): as
// three stills to look at, or as the transparent film that a scene shows.
// There is no callback. The web app waits for the one file with the result,
// which also says what is wrong, so that the model can correct it.
import { existsSync } from "node:fs";
import { readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { MAX_GRAPHIC_FRAMES } from "@reelchemy/edl";
import { type GraphicProps, TAIL_FRAMES } from "@reelchemy/remotion/graphic";
import { z } from "zod";
import { BUNDLE_DIRECTORY, drawInProcess } from "../drawing.ts";
import type { WorkerEnv } from "../env.ts";
import { JobError } from "../job.ts";
import { runProcess, withJobDirectory } from "../process.ts";
import type { Job, JobHandler } from "../run.ts";
import { uploadOnce } from "../upload.ts";
import { compileGraphic, MAX_SOURCE_LENGTH } from "./compile.ts";
import type { GraphicDrawAnswer, GraphicDrawJob } from "./draw.ts";
import { withGate } from "./gate.ts";

const STILLS_TIMEOUT_MS = 60_000;
const FILM_TIMEOUT_MS = 300_000;
const TOOL_TIMEOUT_MS = 30_000;
/** Enough to read every word on it. */
const STILL_SIDE = 960;
/** Where in the scene the stills are, as a share of its frames. The last one shows everything. */
const STILL_AT = [0.25, 0.6, 0.97];

const Color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const Font = z.string().max(1_000);
const Frame = z.int().min(0).max(MAX_GRAPHIC_FRAMES);
const Side = z.int().min(16).max(1_920).multipleOf(2);
/** Strict, so that nothing else can come along, such as an address or a time of the source. */
const PropsSchema = z
  .strictObject({
    width: Side,
    height: Side,
    durationInFrames: Frame.min(1),
    colors: z.strictObject({ background: Color, text: Color, muted: Color, accent: Color, line: Color, card: Color, second: Color }),
    fonts: z.strictObject({ main: Font, hand: Font, narrow: Font }),
    words: z.array(z.strictObject({ text: z.string().max(64), startFrame: Frame, endFrame: Frame })).max(16),
  })
  .refine(({ words, durationInFrames }) => words.every(({ startFrame, endFrame }) => startFrame < endFrame && endFrame <= durationInFrames), { error: "a word lies inside the scene" }) satisfies z.ZodType<GraphicProps>;
const InputSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  source: z.string().min(1).max(MAX_SOURCE_LENGTH),
  graphic: PropsSchema,
  /** Signed for the key that graphicKeys returns as "result". */
  resultUrl: z.url(),
  /** The same for "film". Without it, only stills are drawn. */
  filmUrl: z.url().nullable(),
});

export const graphicKeys = (projectId: string, jobId: string) => ({
  result: `derived/${projectId}/${jobId}/graphic.json`,
  film: `derived/${projectId}/${jobId}/graphic.webm`,
});

/** What the file holds. */
export type GraphicResult =
  | { ok: true; stills: string[]; film: null }
  | { ok: true; stills: []; film: { bytes: number; width: number; height: number; durationMs: number } }
  /** The problems are for the model. They can hold words of its code. */
  | { ok: false; code: "compile" | "refused" | "broken" | "empty" | "timeout"; problems: string[] };

const FilmSchema = z.object({
  streams: z.tuple([z.object({ codec_name: z.literal("vp8"), width: z.int(), height: z.int(), nb_read_packets: z.coerce.number(), tags: z.record(z.string(), z.string()) })]),
});

/** Whether a still shows nothing but the ground that it lies on. */
async function isEmpty(env: WorkerEnv, file: string, ground: string, signal: AbortSignal): Promise<boolean> {
  const seen: Buffer[] = [];
  await runProcess(env.FFMPEG_PATH, ["-v", "error", "-i", file, "-vf", "scale=96:96:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"], {
    timeoutMs: TOOL_TIMEOUT_MS, signal, onOutput: async (chunk) => void seen.push(chunk),
  });
  const plain = Buffer.from(ground.slice(1), "hex");
  return Buffer.concat(seen).every((value, index) => Math.abs(value - plain[index % 3]!) <= 3);
}

interface Wanted {
  graphic: GraphicProps;
  wantsFilm: boolean;
}

export async function drawGraphic(env: WorkerEnv, { source, ...wanted }: Wanted & { source: string }, directory: string, signal: AbortSignal): Promise<GraphicResult> {
  const compiled = await compileGraphic(source);
  return compiled.ok ? drawScript(env, { script: compiled.script, ...wanted }, directory, signal) : compiled;
}

/** Draws a checked script. The tests give it others too, because the page has to hold without the check. */
export async function drawScript(env: WorkerEnv, { script, graphic, wantsFilm }: Wanted & { script: string }, directory: string, signal: AbortSignal): Promise<GraphicResult> {
  const { durationInFrames, colors, width, height } = graphic;
  const film = path.join(directory, "graphic.webm");
  const stills = STILL_AT.map((share, index) => ({ frame: Math.floor((durationInFrames - 1) * share), file: path.join(directory, `still-${index}.png`) }));
  const limit = AbortSignal.timeout(wantsFilm ? FILM_TIMEOUT_MS : STILLS_TIMEOUT_MS);
  let answer: GraphicDrawAnswer | null = null;
  try {
    await withGate(BUNDLE_DIRECTORY, script, ({ serveUrl, page, flags }) => {
      const job: GraphicDrawJob = {
        serveUrl, flags, browser: env.RENDER_BROWSER_PATH ?? null, concurrency: env.RENDER_CONCURRENCY ?? null,
        props: { page, graphic, background: wantsFilm ? null : colors.background },
        stills: wantsFilm ? [] : stills, film: wantsFilm ? film : null,
      };
      return drawInProcess(path.join(import.meta.dirname, "draw.ts"), job, {
        directory, signal: AbortSignal.any([signal, limit]), onMessage: (message) => void (answer = message as GraphicDrawAnswer),
      });
    });
  } catch (error) {
    signal.throwIfAborted();
    if (limit.aborted) return { ok: false, code: "timeout", problems: ["drawing it takes far too long. Draw less, and no loop without an end"] };
    if (!(error instanceof JobError)) throw error;
    return { ok: false, code: "broken", problems: ["the drawing broke the browser. Draw less"] };
  }
  const { problem } = answer ?? { problem: "the drawing could not be drawn" };
  if (problem !== null) return { ok: false, code: "broken", problems: [problem] };

  if (!wantsFilm) {
    const empty = await Promise.all(stills.map(({ file }) => isEmpty(env, file, colors.background, signal)));
    if (empty.at(-1)) return { ok: false, code: "empty", problems: ["nothing can be seen at the end of the scene, when everything should be there"] };
    const side = `scale='if(gt(iw,ih),min(${STILL_SIDE},iw),-2)':'if(gt(iw,ih),-2,min(${STILL_SIDE},ih))'`;
    const pictures = await Promise.all(stills.map(async ({ file }) => {
      await runProcess(env.FFMPEG_PATH, ["-v", "error", "-y", "-i", file, "-vf", side, "-q:v", "3", `${file}.jpg`], { timeoutMs: TOOL_TIMEOUT_MS, signal });
      return (await readFile(`${file}.jpg`)).toString("base64");
    }));
    return { ok: true, stills: pictures, film: null };
  }
  const probe = await runProcess(env.FFPROBE_PATH, ["-v", "error", "-count_packets", "-show_entries", "stream=codec_name,width,height,nb_read_packets:stream_tags", "-of", "json", film], { timeoutMs: TOOL_TIMEOUT_MS, signal });
  const [made] = FilmSchema.safeParse(JSON.parse(probe)).data?.streams ?? [];
  const frames = durationInFrames + TAIL_FRAMES;
  // FFmpeg writes this name in small or in capital letters, depending on its version.
  const isClear = Object.entries(made?.tags ?? {}).some(([name, value]) => name.toLowerCase() === "alpha_mode" && value === "1");
  if (!isClear || made?.width !== width || made.height !== height || made.nb_read_packets !== frames) throw new JobError("graphic", "bad_film");
  return { ok: true, stills: [], film: { bytes: (await stat(film)).size, width, height, durationMs: Math.round((frames * 1_000) / 30) } };
}

async function make(env: WorkerEnv, job: Job, signal: AbortSignal): Promise<void> {
  const input = InputSchema.safeParse(job).data;
  if (!input) throw new JobError("graphic", "invalid_job");
  if (!existsSync(path.join(BUNDLE_DIRECTORY, "index.html"))) throw new JobError("graphic", "no_bundle");
  const { jobId, projectId, source, graphic, resultUrl, filmUrl } = input;
  const keys = graphicKeys(projectId, jobId);
  await withJobDirectory(async (directory) => {
    const started = performance.now();
    const result = await drawGraphic(env, { source, graphic, wantsFilm: filmUrl !== null }, directory, signal);
    const drawMs = Math.round(performance.now() - started);
    // The film first, because the result says that it is there.
    if (result.ok && filmUrl !== null) {
      await uploadOnce(env, path.join(directory, "graphic.webm"), { key: keys.film, url: filmUrl, contentType: "video/webm" }, { signal });
    }
    const file = path.join(directory, "graphic.json");
    await writeFile(file, JSON.stringify({ ...result, drawMs }));
    await uploadOnce(env, file, { key: keys.result, url: resultUrl, contentType: "application/json" }, { signal });
  });
}

/** One at a time, because each uses the whole processor. */
export function createGraphicHandler(env: WorkerEnv): JobHandler {
  let queue: Promise<unknown> = Promise.resolve();
  return (job, { signal }) => {
    const result = queue.then(() => {
      signal.throwIfAborted();
      return make(env, job, signal);
    });
    queue = result.catch(() => undefined);
    return result;
  };
}
