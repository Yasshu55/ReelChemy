// Somebody who is drawn, so that no recording of a person is stored here. The
// networks that find faces and people recognize them as well.
import { rm, writeFile } from "node:fs/promises";
import type { Picture } from "../../workers/media-worker/src/cutout/matte.ts";
import { ffmpeg } from "./media.ts";

export const SIZE = { width: 640, height: 360 };
/** Of the drawn person, in percent. */
export const FACE = { x: 42.8, y: 26.4, width: 14.4, height: 32.5 };
type Color = [number, number, number];

/** A head with hair, a neck and shoulders. Without `isThere`, only the wall. */
export function draw(isThere = true): Picture {
  const pixels = new Uint8Array(SIZE.width * SIZE.height * 3);
  const paint = (color: Color, isInside: (x: number, y: number) => boolean) => {
    for (let y = 0; y < SIZE.height; y += 1) for (let x = 0; x < SIZE.width; x += 1) if (isInside(x, y)) pixels.set(color, (y * SIZE.width + x) * 3);
  };
  const oval = (color: Color, cx: number, cy: number, rx: number, ry: number) => paint(color, (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1);
  paint([70, 110, 140], () => true);
  if (!isThere) return { ...SIZE, pixels };
  oval([40, 50, 90], 320, 380, 130, 130);
  paint([205, 150, 120], (x, y) => Math.abs(x - 320) < 22 && y > 190 && y < 270);
  oval([50, 32, 22], 320, 135, 56, 72);
  oval([222, 170, 140], 320, 152, 46, 60);
  oval([30, 20, 20], 302, 142, 6, 4);
  oval([30, 20, 20], 338, 142, 6, 4);
  oval([200, 145, 115], 320, 163, 5, 8);
  oval([160, 70, 70], 320, 185, 16, 4);
  return { ...SIZE, pixels };
}

/** A video like a master, with one picture for each frame. */
export async function filmOf(pictures: readonly Picture[], file: string): Promise<void> {
  const raw = `${file}.rgb`;
  await writeFile(raw, Buffer.concat(pictures.map(({ pixels }) => pixels)));
  await ffmpeg([
    ...["-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${SIZE.width}x${SIZE.height}`, "-r", "30", "-i", raw],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-g", "15", "-pix_fmt", "yuv420p", file],
  ]);
  await rm(raw);
}
