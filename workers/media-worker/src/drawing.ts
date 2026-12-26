// What an export and a look at some stills share: the files of an edit, served
// to the program that draws them.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { type CutoutPart, type EdlV1, EdlV1Schema, giantStretches, limitStretches, type Stretch, usedAssets } from "@reelchemy/edl";
import { z } from "zod";
import { cutOut } from "./cutout/index.ts";
import { downloadStored, DownloadError } from "./download.ts";
import type { DrawJob } from "./draw.ts";
import type { WorkerEnv } from "./env.ts";
import { errorCode, JobError } from "./job.ts";
import { childEnvironment } from "./process.ts";

/** Made by scripts/bundle.ts. */
export const BUNDLE_DIRECTORY = path.resolve(import.meta.dirname, "../build/composition");
const MAX_VIDEO_BYTES = 2_000_000_000;
/** A normalized picture, or music. Far more than one needs. */
const MAX_PICTURE_BYTES = 40_000_000;
const STOP_GRACE_MS = 10_000;

const assetFields = { assetId: z.uuid(), url: z.url(), bytes: z.int().positive().max(MAX_PICTURE_BYTES) };

/** The edit and its files, as the web app sends them. */
export const DrawingSchema = z.object({
  jobId: z.uuid(),
  projectId: z.uuid(),
  /** The frozen edit. Later changes in the editor do not reach it. */
  edl: EdlV1Schema,
  /** The pictures that the scenes of this edit show, and its music. */
  assets: z
    .array(
      z.union([
        z.object({
          ...assetFields,
          contentType: z.enum(["image/png", "image/jpeg", "video/mp4", "video/webm"]),
          width: z.int().positive(),
          height: z.int().positive(),
          /** Only for clips. */
          durationMs: z.int().positive().nullable().default(null),
          /** Whom to name, for the end of the video. */
          credit: z.string().max(300).nullable().default(null),
        }),
        z.object({ ...assetFields, contentType: z.literal("audio/mp4") }),
      ]),
    )
    .max(80)
    .default([]),
});
type Drawing = z.infer<typeof DrawingSchema>;
type Kind = "render" | "stills";

/** Refuses what could not be drawn completely, before anything is downloaded. */
export function checkDrawing(kind: Kind, { edl, assets }: Drawing): void {
  // Never leaves a scene or the music out without saying so.
  const given = new Map(assets.map(({ assetId, contentType }) => [assetId, contentType === "audio/mp4"]));
  if (usedAssets(edl).some(({ assetId, sceneId }) => given.get(assetId) !== (sceneId === null))) throw new JobError(kind, "asset_missing");
  if (!existsSync(path.join(BUNDLE_DIRECTORY, "index.html"))) throw new JobError(kind, "no_bundle");
}

export const derivedPrefix = (env: WorkerEnv, projectId: string) =>
  `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/derived/${projectId}/`;

/** Fetches the video and the pictures of an edit. */
export async function fetchDrawing(env: WorkerEnv, { projectId, assets }: Drawing, masterUrl: string, directory: string, signal: AbortSignal) {
  const allowedPrefix = derivedPrefix(env, projectId);
  const master = path.join(directory, "master.mp4");
  const pictures = assets.map((asset) => ({ ...asset, file: path.join(directory, `picture-${asset.assetId}`) }));
  await Promise.all([
    downloadStored(masterUrl, master, { allowedPrefix, maxBytes: MAX_VIDEO_BYTES, signal }),
    ...pictures.map(async ({ url, file, bytes }) => {
      await downloadStored(url, file, { allowedPrefix, maxBytes: bytes, signal });
      if ((await stat(file)).size !== bytes) throw new DownloadError("size_mismatch");
    }),
  ]);
  return { master, pictures };
}

interface DrawingFiles {
  master: string;
  pictures: Awaited<ReturnType<typeof fetchDrawing>>["pictures"];
  /** The joined sound. Stills have none. */
  track?: string;
  cutout: { file: string; parts: CutoutPart[] } | null;
}

/** Draws an edit, as a video or as stills. */
export function drawEdit(
  env: WorkerEnv,
  edl: EdlV1,
  { master, pictures, track, cutout }: DrawingFiles,
  job: Pick<DrawJob, "output" | "stills">,
  options: { directory: string; signal: AbortSignal; onProgress: (share: number) => void },
): Promise<void> {
  return withFileServer(
    {
      "master.mp4": { file: master, type: "video/mp4" },
      ...(track ? { "track.wav": { file: track, type: "audio/wav" } } : {}),
      ...(cutout ? { "cutout.mp4": { file: cutout.file, type: "video/mp4" } } : {}),
      ...Object.fromEntries(pictures.map(({ assetId, file, contentType }) => [assetId, { file, type: contentType }])),
    },
    (urlOf) => {
      const music = pictures.find(({ assetId }) => assetId === edl.music?.assetId);
      return draw(
        {
          ...job,
          bundle: BUNDLE_DIRECTORY,
          browser: env.RENDER_BROWSER_PATH ?? null,
          concurrency: env.RENDER_CONCURRENCY ?? null,
          props: {
            edl,
            videoUrl: urlOf("master.mp4"),
            audioUrl: urlOf(track ? "track.wav" : "master.mp4"),
            // Stills are silent.
            ...(music && track ? { musicUrl: urlOf(music.assetId) } : {}),
            cutouts: cutout ? [{ url: urlOf("cutout.mp4"), parts: cutout.parts }] : [],
            assets: Object.fromEntries(
              pictures.flatMap((picture) => {
                if (picture.contentType === "audio/mp4") return [];
                const { assetId, width, height, durationMs, credit } = picture;
                return [[assetId, { url: urlOf(assetId), width, height, ...(durationMs === null ? {} : { durationMs }), ...(credit === null ? {} : { credit }) }]];
              }),
            ),
          },
        },
        options,
      );
    },
  );
}

/** The people in the scenes with giant words. Without them the words stay in front. */
export async function findOutlines(env: WorkerEnv, edl: EdlV1, masterFile: string, directory: string, signal: AbortSignal, isWanted: (stretch: Stretch) => boolean = () => true) {
  const stretches = limitStretches(giantStretches(edl).filter(isWanted));
  const { views, meta: { picture } } = edl;
  if (stretches.length === 0 || !views || !picture) return null;
  try {
    return await cutOut(env, { masterFile, picture }, { stretches, views }, directory, { signal });
  } catch (error) {
    signal.throwIfAborted();
    console.warn(`outlines were not found: ${errorCode("render", error, signal)}`);
    return null;
  }
}

/**
 * Serves the job's own files to the renderer, which reads only http addresses.
 * Listens on loopback, under a path that nobody else can guess.
 */
async function withFileServer<T>(
  files: Record<string, { file: string; type: string }>,
  work: (urlOf: (name: string) => string) => Promise<T>,
): Promise<T> {
  const secret = randomUUID();
  const server = createServer((request, response) => {
    const [, given, name = ""] = (request.url ?? "").split("/");
    const found = given === secret && Object.hasOwn(files, name) ? files[name] : undefined;
    if (!found) {
      response.writeHead(404).end();
      return;
    }
    stat(found.file).then(
      ({ size }) => {
        response.writeHead(200, {
          "content-type": found.type,
          "content-length": size,
          "access-control-allow-origin": "*",
        });
        if (request.method === "HEAD") response.end();
        else createReadStream(found.file).on("error", () => response.destroy()).pipe(response);
      },
      () => response.writeHead(404).end(),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(undefined));
  });
  const address = server.address();
  const port = address && typeof address === "object" ? address.port : 0;
  try {
    return await work((name) => `http://127.0.0.1:${port}/${secret}/${name}`);
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** Draws the video into a file. */
const draw = (job: DrawJob, { onProgress, ...options }: { directory: string; signal: AbortSignal; onProgress: (share: number) => void }) =>
  drawInProcess(path.join(import.meta.dirname, "draw.ts"), job, { ...options, onMessage: (share) => onProgress(Number(share)) });

/** Runs one of our drawing programs. Settles only after its process ended. */
export function drawInProcess(
  program: string,
  job: object,
  { directory, signal, onMessage }: { directory: string; signal: AbortSignal; onMessage: (message: unknown) => void },
): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(process.execPath, [program], {
      env: { ...childEnvironment(), TEMP: directory, TMP: directory, TMPDIR: directory },
      shell: false,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      windowsHide: true,
    });
    let timer: NodeJS.Timeout | undefined;
    const stop = () => {
      if (child.connected) child.disconnect();
      // Time to close the browser, which would outlive a killed parent.
      timer ??= setTimeout(() => child.kill("SIGKILL"), STOP_GRACE_MS);
    };
    signal.addEventListener("abort", stop, { once: true });
    const settle = (code: number | null) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0) resolve();
      else reject(new JobError("render", "draw_failed"));
    };
    child.on("message", onMessage);
    child.on("error", () => child.pid === undefined && settle(null));
    child.on("exit", settle);
    child.send(job, () => {});
  });
}
