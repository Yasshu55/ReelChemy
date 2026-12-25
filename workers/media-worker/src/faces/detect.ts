// Finds the faces in one picture with YuNet (models/NOTICE.md).
import { readFileSync } from "node:fs";
import { run } from "./network.ts";
import { type Graph, readGraph } from "./onnx.ts";

/** In pixels of the picture it was found in. */
export interface Face {
  x: number;
  y: number;
  width: number;
  height: number;
  score: number;
}

const STRIDES = [8, 16, 32] as const;
const OUTPUTS = new Set(STRIDES.flatMap((stride) => [`cls_${stride}`, `obj_${stride}`, `bbox_${stride}`]));
/** Two boxes that share more than this are one face. */
const SAME_FACE = 0.3;

let model: Graph | undefined;
const load = () => (model ??= readGraph(readFileSync(new URL("../../models/yunet.onnx", import.meta.url))));

export function overlap(a: Omit<Face, "score">, b: Omit<Face, "score">): number {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (width <= 0 || height <= 0) return 0;
  const shared = width * height;
  return shared / (a.width * a.height + b.width * b.height - shared);
}

/**
 * @param pixels blue, green and red of every pixel
 * @param width and height must be multiples of 32
 */
export function detectFaces(pixels: Uint8Array, width: number, height: number, minScore: number): Face[] {
  if (width % 32 !== 0 || height % 32 !== 0 || pixels.length !== width * height * 3) throw new Error("the picture has the wrong size");
  const values = run(load(), { width, height, channels: 3, data: Float32Array.from(pixels) }, OUTPUTS);
  const found: Face[] = [];
  for (const stride of STRIDES) {
    const [kind, object, box] = (["cls", "obj", "bbox"] as const).map((name) => values.get(`${name}_${stride}`)!.data) as [Float32Array, Float32Array, Float32Array];
    const columns = width / stride;
    for (let i = 0; i < kind.length; i += 1) {
      const score = Math.sqrt(kind[i]! * object[i]!);
      if (score < minScore) continue;
      const [w, h] = [Math.exp(box[i * 4 + 2]!) * stride, Math.exp(box[i * 4 + 3]!) * stride];
      const x = ((i % columns) + box[i * 4]!) * stride - w / 2;
      const y = (Math.floor(i / columns) + box[i * 4 + 1]!) * stride - h / 2;
      found.push({ x, y, width: w, height: h, score });
    }
  }
  const faces: Face[] = [];
  for (const face of found.sort((a, b) => b.score - a.score)) {
    if (faces.every((other) => overlap(face, other) <= SAME_FACE)) faces.push(face);
  }
  return faces;
}
