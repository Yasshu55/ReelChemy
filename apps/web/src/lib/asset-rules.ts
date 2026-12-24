// Shared by the browser and the API, so both apply the same limits.

/** 10 MiB. The worker has the same limit. */
export const MAX_IMAGE_BYTES = 10_485_760;
/** Pictures that a project shows at once. */
export const MAX_IMAGES = 8;
export const MAX_DESCRIPTION_LENGTH = 200;

export const IMAGE_TYPES = ["image/png", "image/jpeg"] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];
export const isImageType = (type: string): type is ImageType =>
  (IMAGE_TYPES as readonly string[]).includes(type);

export interface ImageTicket {
  assetId: string;
  uploadUrl: string;
}
