// How the editor adds, loads and removes pictures and music.
import {
  type ImageTicket,
  isImageType,
  MAX_DESCRIPTION_LENGTH,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_MUSIC_BYTES,
  musicTypeOf,
} from "./asset-rules";
import type { ProjectAsset } from "./project-client";
import type { PutOptions } from "./upload-client";

type ApiFetch = (input: string, init?: RequestInit) => Promise<Response>;

const MESSAGES: Record<string, string> = {
  unsupported_type: "Please choose a PNG or JPEG picture.",
  empty: "That file is empty.",
  too_large: "That picture is over 10 MB.",
  too_many_images: `A project can have ${MAX_IMAGES} pictures. Remove one first.`,
  asset_in_use: "The video shows this picture now. Remove its scene first.",
  upload_missing: "The upload did not finish. Remove it and add the picture again.",
  picture_unsupported: "This file is not a PNG or JPEG picture.",
  picture_damaged: "This picture is damaged and could not be read.",
  picture_too_large: "This picture has too many pixels. Up to 40 megapixels work.",
  picture_animated: "Moving pictures are not supported.",
  asset_deadline: "Preparing the picture took too long. Please try again.",
  worker_unreachable: "The processing service is not running.",
  asset_worker_unreachable: "The processing service is not running.",
  media_expired: "This project's files were deleted after 7 days.",
  rate_limited: "Too many pictures in a short time. Please wait ten minutes.",
  signed_out: "Your session ended. Please sign in again.",
};
export const describeImageFailure = (code: string | null) =>
  MESSAGES[code ?? ""] ?? "The picture could not be added. Please try again.";
/** Trying again cannot help, because the file itself is the problem. */
export const needsNewPicture = (code: string | null) =>
  code?.startsWith("picture_") || code === "upload_missing";

export function checkImage(file: Pick<File, "type" | "size">): string | null {
  if (!isImageType(file.type)) return "unsupported_type";
  if (file.size === 0) return "empty";
  return file.size > MAX_IMAGE_BYTES ? "too_large" : null;
}

const MUSIC_MESSAGES: Record<string, string> = {
  ...MESSAGES,
  unsupported_type: "Please choose an MP3, M4A or WAV file.",
  too_large: "That file is over 50 MB.",
  too_much_music: "A project can have one piece of music. Remove the other one first.",
  asset_in_use: "The video plays this music now. Take it out of the video first.",
  upload_missing: "The upload did not finish. Remove it and add the music again.",
  music_unsupported: "This file is not MP3, M4A or WAV music.",
  music_damaged: "This file is damaged and could not be read.",
  music_too_short: "This piece is shorter than a second.",
  music_silent: "Nothing can be heard in this file.",
  asset_deadline: "Preparing the music took too long. Please try again.",
  rate_limited: "Too many files in a short time. Please wait ten minutes.",
};
export const describeMusicFailure = (code: string | null) =>
  MUSIC_MESSAGES[code ?? ""] ?? "The music could not be added. Please try again.";
export const needsNewMusic = (code: string | null) =>
  code?.startsWith("music_") || code === "upload_missing";

export function checkMusic(file: Pick<File, "name" | "size">): string | null {
  if (!musicTypeOf(file.name)) return "unsupported_type";
  if (file.size === 0) return "empty";
  return file.size > MAX_MUSIC_BYTES ? "too_large" : null;
}

const errorOf = async (response: Response) =>
  response.status === 401
    ? "signed_out"
    : (((await response.json()) as { error?: string }).error ?? "failed");

/** Asks the worker to prepare an uploaded picture. Null once that has started. */
export async function prepareImage(
  apiFetch: ApiFetch,
  projectId: string,
  assetId: string,
): Promise<string | null> {
  try {
    const path = `/api/projects/${projectId}/assets/${assetId}/process`;
    const response = await apiFetch(path, { method: "POST" });
    return response.ok ? null : await errorOf(response);
  } catch {
    return "failed";
  }
}

export async function removeImage(
  apiFetch: ApiFetch,
  projectId: string,
  assetId: string,
): Promise<string | null> {
  try {
    const response = await apiFetch(`/api/projects/${projectId}/assets/${assetId}`, { method: "DELETE" });
    return response.ok ? null : await errorOf(response);
  } catch {
    return "failed";
  }
}

interface Ways {
  apiFetch: ApiFetch;
  put: (options: PutOptions) => Promise<number>;
}
type Watch = Pick<PutOptions, "signal" | "onProgress">;

/** Uploads one picture and starts preparing it. Null, or an error code. */
export async function addImage(ways: Ways, projectId: string, { file, description, ...watch }: Watch & { file: File; description: string }): Promise<string | null> {
  return checkImage(file) ?? addFile(ways, projectId, file, { contentType: file.type, description }, watch);
}

/** The same for music, which needs the user's yes to having the right to use it. */
export async function addMusic(ways: Ways, projectId: string, { file, rightsConfirmed, ...watch }: Watch & { file: File; rightsConfirmed: boolean }): Promise<string | null> {
  const contentType = musicTypeOf(file.name);
  const invalid = checkMusic(file);
  if (invalid || !contentType) return invalid;
  return addFile(ways, projectId, file, { contentType, description: file.name.slice(0, MAX_DESCRIPTION_LENGTH), rightsConfirmed }, watch);
}

async function addFile(
  { apiFetch, put }: Ways,
  projectId: string,
  file: File,
  about: { contentType: string; description: string; rightsConfirmed?: boolean },
  { signal, onProgress }: Watch,
): Promise<string | null> {
  const { contentType } = about;
  const body = JSON.stringify({ requestId: crypto.randomUUID(), contentLength: file.size, ...about });
  const ask = () =>
    apiFetch(`/api/projects/${projectId}/assets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      signal,
    });
  try {
    // A lost answer is asked for again. The same ID makes one picture.
    const response = await ask().catch(ask);
    if (!response.ok) return await errorOf(response);
    const { assetId, uploadUrl } = (await response.json()) as ImageTicket;
    const status = await put({ url: uploadUrl, file, contentType, signal, onProgress });
    return status === 200 ? await prepareImage(apiFetch, projectId, assetId) : "failed";
  } catch {
    return "failed";
  }
}

/** A picture in memory. Renewed links do not change it, so nothing flickers. */
export interface LoadedPicture {
  url: string;
  width: number;
  height: number;
  durationMs?: number;
  /** Whom to name for a file of the library. */
  credit?: string;
}

/** Loads and decodes a picture, so that it can be drawn at once. */
export async function loadPicture({ url, width, height, durationMs, credit, kind }: ProjectAsset, signal: AbortSignal): Promise<LoadedPicture> {
  if (!url || !width || !height) throw new Error("not ready");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("picture not available");
  // A type that says what it is, or a browser may refuse to play it.
  const blob = await response.blob();
  const blobUrl = URL.createObjectURL(durationMs === null ? blob : new Blob([blob], { type: kind === "graphic" ? "video/webm" : "video/mp4" }));
  const file = { url: blobUrl, width, height, ...(credit ? { credit } : {}) };
  if (durationMs !== null) return { ...file, durationMs };
  try {
    const image = new Image();
    image.src = blobUrl;
    await image.decode();
    signal.throwIfAborted();
  } catch (error) {
    URL.revokeObjectURL(blobUrl);
    throw error;
  }
  return file;
}

/** Loads a piece of music into memory, so that it can be played at any place at once. */
export async function loadSound({ url }: Pick<ProjectAsset, "url">, signal: AbortSignal): Promise<string> {
  if (!url) throw new Error("not ready");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("music not available");
  return URL.createObjectURL(new Blob([await response.blob()], { type: "audio/mp4" }));
}
