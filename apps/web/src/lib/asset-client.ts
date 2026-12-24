// How the editor adds, loads and removes pictures.
import {
  type ImageTicket,
  isImageType,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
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

/** Uploads one picture and starts preparing it. Null, or an error code. */
export async function addImage(
  { apiFetch, put }: { apiFetch: ApiFetch; put: (options: PutOptions) => Promise<number> },
  projectId: string,
  { file, description, signal, onProgress }: Pick<PutOptions, "signal" | "onProgress"> & {
    file: File;
    description: string;
  },
): Promise<string | null> {
  const invalid = checkImage(file);
  if (invalid) return invalid;
  const body = JSON.stringify({
    requestId: crypto.randomUUID(),
    contentType: file.type,
    contentLength: file.size,
    description,
  });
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
    const status = await put({ url: uploadUrl, file, contentType: file.type, signal, onProgress });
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
}

/** Loads and decodes a picture, so that it can be drawn at once. */
export async function loadPicture({ url, width, height, durationMs }: ProjectAsset, signal: AbortSignal): Promise<LoadedPicture> {
  if (!url || !width || !height) throw new Error("not ready");
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("picture not available");
  // A type that says what it is, or a browser may refuse to play it.
  const blob = await response.blob();
  const blobUrl = URL.createObjectURL(durationMs === null ? blob : new Blob([blob], { type: "video/mp4" }));
  if (durationMs !== null) return { url: blobUrl, width, height, durationMs };
  try {
    const image = new Image();
    image.src = blobUrl;
    await image.decode();
    signal.throwIfAborted();
  } catch (error) {
    URL.revokeObjectURL(blobUrl);
    throw error;
  }
  return { url: blobUrl, width, height };
}
