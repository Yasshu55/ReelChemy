// Reads what a picture file says about itself, before any decoder sees it. A
// few kilobytes can claim to be a picture of billions of pixels.

const MAX_PIXELS = 40_000_000;
const MAX_SIDE = 8_192;

type PictureErrorCode = "unsupported" | "damaged" | "too_large" | "animated";

/** The file itself is the problem, so trying again cannot help. */
export class PictureError extends Error {
  readonly code: PictureErrorCode;

  constructor(code: PictureErrorCode) {
    super(`picture ${code}`);
    this.name = "PictureError";
    this.code = code;
  }
}

export type PictureType = "image/png" | "image/jpeg";
export interface PictureInfo {
  type: PictureType;
  /** As stored. `orientation` is not applied yet. */
  width: number;
  height: number;
  /** How a camera was held, 1 to 8 as in EXIF. 1 is upright. */
  orientation: number;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Markers with the size of the picture. The others in this range are tables. */
const isFrameHeader = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

function readPng(file: Buffer): Omit<PictureInfo, "type"> {
  let size: { width: number; height: number } | null = null;
  for (let at = PNG.length; at + 8 <= file.length; ) {
    const length = file.readUInt32BE(at);
    const name = file.toString("latin1", at + 4, at + 8);
    if (at === PNG.length) {
      if (name !== "IHDR" || length !== 13 || at + 16 > file.length) break;
      size = { width: file.readUInt32BE(at + 8), height: file.readUInt32BE(at + 12) };
    }
    // Animated PNGs say so before the first picture.
    if (name === "acTL") throw new PictureError("animated");
    if (name === "IDAT") break;
    at += 12 + length;
  }
  if (!size) throw new PictureError("damaged");
  return { ...size, orientation: 1 };
}

/** The orientation in an EXIF block, or 1 if it has none that makes sense. */
function readOrientation(exif: Buffer): number {
  const isLittle = exif.toString("latin1", 0, 2) === "II";
  const u16 = (at: number) => (at + 2 > exif.length ? 0 : isLittle ? exif.readUInt16LE(at) : exif.readUInt16BE(at));
  const u32 = (at: number) => (at + 4 > exif.length ? 0 : isLittle ? exif.readUInt32LE(at) : exif.readUInt32BE(at));
  const table = u32(4);
  const entries = Math.min(u16(table), 200);
  for (let i = 0; i < entries; i += 1) {
    const entry = table + 2 + i * 12;
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : 1;
  }
  return 1;
}

function readJpeg(file: Buffer): Omit<PictureInfo, "type"> {
  let orientation = 1;
  for (let at = 2; at + 4 <= file.length; ) {
    if (file[at] !== 0xff) break;
    const marker = file[at + 1]!;
    // Fill bytes, and markers without a body.
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    const length = file.readUInt16BE(at + 2);
    const body = file.subarray(at + 4, at + 2 + length);
    if (length < 2 || body.length < length - 2) break;
    if (isFrameHeader(marker)) {
      if (body.length < 5) break;
      return { width: body.readUInt16BE(3), height: body.readUInt16BE(1), orientation };
    }
    if (marker === 0xe1 && body.toString("latin1", 0, 6) === "Exif\0\0") orientation = readOrientation(body.subarray(6));
    at += 2 + length;
  }
  throw new PictureError("damaged");
}

/** Throws a PictureError for anything but one still PNG or JPEG of a sane size. */
export function readPicture(file: Buffer): PictureInfo {
  const isPng = file.subarray(0, PNG.length).equals(PNG);
  const isJpeg = file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff;
  if (!isPng && !isJpeg) throw new PictureError("unsupported");
  const info = isPng ? readPng(file) : readJpeg(file);
  const { width, height } = info;
  if (width < 1 || height < 1) throw new PictureError("damaged");
  if (Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS) throw new PictureError("too_large");
  return { type: isPng ? "image/png" : "image/jpeg", ...info };
}
