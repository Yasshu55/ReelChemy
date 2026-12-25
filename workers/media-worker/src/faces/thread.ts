// Finds faces beside the main thread, which has to answer in the meantime.
import { parentPort } from "node:worker_threads";
import { detectFaces } from "./detect.ts";

export interface Question {
  pixels: Uint8Array;
  width: number;
  height: number;
}

const MIN_SCORE = 0.6;

parentPort?.on("message", ({ pixels, width, height }: Question) => {
  parentPort?.postMessage(detectFaces(pixels, width, height, MIN_SCORE));
});
