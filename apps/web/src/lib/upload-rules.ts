// Shared by the browser and the API, so both apply the same limits.

/** 500 MiB. A test keeps this equal to the limit in r2.ts. */
export const MAX_FILE_BYTES = 524_288_000;
export const MAX_DURATION_SECONDS = 300;

const CONTENT_TYPES = {
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
} as const;
export type VideoExtension = keyof typeof CONTENT_TYPES;

export const ACCEPTED_FILES = Object.keys(CONTENT_TYPES)
  .map((extension) => `.${extension}`)
  .join(",");

export function videoExtension(filename: string): VideoExtension | null {
  const extension = /[^.]\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase();
  return extension !== undefined && Object.hasOwn(CONTENT_TYPES, extension)
    ? (extension as VideoExtension)
    : null;
}

/** The type comes from the extension. Ingest checks the actual content. */
export function videoContentType(extension: VideoExtension): string {
  return CONTENT_TYPES[extension];
}

export interface UploadTicket {
  projectId: string;
  uploadUrl: string;
  contentType: string;
}
