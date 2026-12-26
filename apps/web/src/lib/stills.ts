// Asks the worker to draw some frames of an edit, so that a model can look at
// them before the edit is saved (SPEC.md §7.8). There is no callback: the one
// file is asked for until it is there. Without it the edit goes on unseen.
import type { EdlV1 } from "@reelchemy/edl";
import { z } from "zod";
import { findProject } from "../db/projects";
import { assetManifest } from "./assets";
import { type IngestContext, URL_MARGIN_SECONDS } from "./ingest";
import type { LlmImage } from "./llm";
import { presign } from "./r2";
import { DispatchError, dispatchJob } from "./worker";

const DEADLINE_SECONDS = 270;
const POLL_MS = 2_500;
const DOWNLOAD_TIMEOUT_MS = 30_000;
/** 36 pictures with a side of 960. Models refuse more than 5 MB for one. */
const MAX_FILE_BYTES = 60_000_000;
const MAX_STILL_LENGTH = 5_000_000;

const FileSchema = z.object({ stills: z.array(z.string().min(1).max(MAX_STILL_LENGTH)) });

/** A job whose only result is one file with pictures. */
interface PictureJob {
  kind: "stills" | "frames";
  jobId: string;
  /** The one file, which the job writes. */
  key: string;
  seconds: number;
  /** How many pictures it must hold. */
  count: number;
  input: Record<string, unknown>;
}

/** Must match stillsKey in the worker's stills.ts. A test compares them. */
export const stillsKey = (projectId: string, jobId: string) => `derived/${projectId}/${jobId}/stills.json`;

/** The frames as pictures, in the same order. They are silent, so the music stays away. Null if that did not work in time. */
export async function drawStills(
  { env, db, send = fetch }: IngestContext,
  { userId, projectId }: { userId: string; projectId: string },
  { music: _, ...edl }: EdlV1,
  frames: readonly number[],
  endsAt: number,
): Promise<LlmImage[] | null> {
  const project = await findProject(db, userId, projectId);
  const seconds = Math.min(DEADLINE_SECONDS, Math.floor((endsAt - Date.now()) / 1000));
  if (!project?.playbackKey || seconds < 20 || frames.length === 0) return null;
  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const manifest = await assetManifest({ env, db }, { userId, projectId, edl }, expiresInSeconds);
  if (!manifest.ok) return null;

  const jobId = crypto.randomUUID();
  const masterUrl = await presign(env, { method: "GET", key: project.playbackKey, expiresInSeconds });
  return awaitPictures({ env, send }, { kind: "stills", jobId, key: stillsKey(projectId, jobId), seconds, count: frames.length, input: { projectId, edl, assets: manifest.assets, masterUrl, frames } });
}

/** Starts such a job and asks for its file until it is there. Null if that did not work in time. */
export async function awaitPictures({ env, send = fetch }: Pick<IngestContext, "env" | "send">, { kind, jobId, key, seconds, count, input }: PictureJob): Promise<LlmImage[] | null> {
  const expiresInSeconds = seconds + URL_MARGIN_SECONDS;
  const deadline = new Date(Date.now() + seconds * 1000);
  const [outputUrl, readUrl] = await Promise.all([
    presign(env, { method: "PUT", key, expiresInSeconds, headers: { "content-type": "application/json", "if-none-match": "*" } }),
    presign(env, { method: "GET", key, expiresInSeconds }),
  ]);
  try {
    await dispatchJob(env, { kind, jobId, deadline, input: { ...input, outputUrl } }, send);
  } catch (error) {
    if (error instanceof DispatchError) return null;
    throw error;
  }
  while (Date.now() < deadline.getTime()) {
    const file = await read(send, readUrl);
    if (file !== "missing") return file?.length === count ? toImages(file) : null;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

/** Null if the file is there and holds something else. */
const toImages = (file: readonly string[]) => file.map((base64): LlmImage => ({ type: "image/jpeg", base64 }));

/** The pictures of such a file that is there already. Null if it is not. */
export async function readPictures(send: typeof fetch, url: string): Promise<LlmImage[] | null> {
  const file = await read(send, url);
  return file === "missing" || file === null ? null : toImages(file);
}

async function read(send: typeof fetch, url: string): Promise<string[] | "missing" | null> {
  try {
    const response = await send(url, { redirect: "manual", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
    if (response.status !== 200 || Number(response.headers.get("content-length") ?? 0) > MAX_FILE_BYTES) {
      await response.body?.cancel();
      return response.status === 200 ? null : "missing";
    }
    const text = await response.text();
    try {
      return FileSchema.safeParse(JSON.parse(text)).data?.stills ?? null;
    } catch {
      return null;
    }
  } catch {
    // A lost connection. The original error can contain the signed URL.
    return "missing";
  }
}
