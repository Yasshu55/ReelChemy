import { AwsV4Signer } from "aws4fetch";
import type { WebEnv } from "./env";

export const MAX_UPLOAD_BYTES = 104_857_600;
export const UPLOAD_URL_TTL_SECONDS = 10 * 60;
export const PLAYBACK_URL_TTL_SECONDS = 2 * 60 * 60;
const MAX_URL_TTL_SECONDS = 7 * 24 * 60 * 60;

export type R2Settings = Pick<
  WebEnv,
  "R2_ACCOUNT_ID" | "R2_ACCESS_KEY_ID" | "R2_SECRET_ACCESS_KEY" | "R2_BUCKET"
>;

export interface PresignOptions {
  method: "PUT" | "GET" | "HEAD" | "DELETE";
  key: string;
  expiresInSeconds: number;
  /** The caller must send exactly these headers. R2 rejects any other value. */
  headers?: Record<string, string>;
  /** Content-Disposition of the answer, such as a download's file name. */
  responseDisposition?: string;
}

/**
 * Signs one method on one object. The URL grants access by itself, so never
 * log or store it.
 */
export async function presign(
  settings: R2Settings,
  { method, key, expiresInSeconds, headers = {}, responseDisposition }: PresignOptions,
): Promise<string> {
  // URL parsing would resolve "." and ".." to a different object.
  if (key.split("/").some((part) => /^\.{0,2}$/.test(part))) {
    throw new RangeError("invalid object key");
  }
  if (
    !Number.isInteger(expiresInSeconds) ||
    expiresInSeconds < 1 ||
    expiresInSeconds > MAX_URL_TTL_SECONDS
  ) {
    throw new RangeError("invalid URL lifetime");
  }
  const path = [settings.R2_BUCKET, ...key.split("/")]
    .map(encodeURIComponent)
    .join("/");
  const url = new URL(
    `https://${settings.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${path}`,
  );
  url.searchParams.set("X-Amz-Expires", String(expiresInSeconds));

  if (responseDisposition !== undefined) {
    url.searchParams.set("response-content-disposition", responseDisposition);
  }

  const signed = await new AwsV4Signer({
    method,
    url: url.href,
    headers,
    accessKeyId: settings.R2_ACCESS_KEY_ID,
    secretAccessKey: settings.R2_SECRET_ACCESS_KEY,
    service: "s3",
    region: "auto",
    signQuery: true,
    // Without this, aws4fetch leaves Content-Type and Content-Length unsigned.
    allHeaders: true,
  }).sign();
  return signed.url.href;
}

/** Signs an upload of exactly `contentLength` bytes of `contentType`. */
export async function presignUpload(
  settings: R2Settings,
  upload: { key: string; contentType: string; contentLength: number },
): Promise<string> {
  const { key, contentType, contentLength } = upload;
  if (
    !Number.isInteger(contentLength) ||
    contentLength < 1 ||
    contentLength > MAX_UPLOAD_BYTES
  ) {
    throw new RangeError(`upload must be 1 to ${MAX_UPLOAD_BYTES} bytes`);
  }
  return presign(settings, {
    method: "PUT",
    key,
    expiresInSeconds: UPLOAD_URL_TTL_SECONDS,
    headers: {
      "content-type": contentType,
      "content-length": String(contentLength),
    },
  });
}
