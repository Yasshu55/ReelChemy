// Works on one picture at a time beside the main thread.
import { parentPort } from "node:worker_threads";
import { fit, guess, type Guess, type Picture, type Region } from "./matte.ts";

export type Question = { picture: Picture; region: Region; guessed?: Guess };

parentPort?.on("message", ({ picture, region, guessed }: Question) => {
  parentPort?.postMessage(guessed ? fit(picture, region, guessed) : guess(picture, region));
});
