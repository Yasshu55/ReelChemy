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

/** 50 MiB. The worker has the same limit. */
export const MAX_MUSIC_BYTES = 52_428_800;
/** One piece plays under a video, so a project shows one at once. */
export const MAX_MUSIC = 1;

export const MUSIC_TYPES = ["audio/mpeg", "audio/mp4", "audio/wav"] as const;
export type MusicType = (typeof MUSIC_TYPES)[number];
export const isMusicType = (type: string): type is MusicType =>
  (MUSIC_TYPES as readonly string[]).includes(type);

/** Browsers disagree about the types of sound files, so the name decides. */
const MUSIC_ENDINGS: Record<string, MusicType> = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav" };
export const MUSIC_FILES = Object.keys(MUSIC_ENDINGS).map((ending) => `.${ending}`).join(",");
export const musicTypeOf = (fileName: string): MusicType | null => MUSIC_ENDINGS[/\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? ""] ?? null;

export interface ImageTicket {
  assetId: string;
  uploadUrl: string;
}
