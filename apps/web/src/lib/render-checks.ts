// What the worker measures in a finished export, and what the user is told.
import { z } from "zod";

/** ExportChecks in the worker's export-checks.ts. */
export const ExportChecksSchema = z.object({
  loudness: z.number().min(-100).max(20).nullable(),
  blackMs: z.int().nonnegative().max(2_147_483_647),
  cutWords: z.int().nonnegative().max(1_000_000),
  cutFaceFrames: z.int().nonnegative().max(10_000_000),
});
export type ExportChecks = z.infer<typeof ExportChecksSchema>;

/** Platforms bring videos to about -14 LUFS. Within this, nobody hears a difference. */
const [QUIETEST, LOUDEST] = [-19, -10];
const FPS = 30;
/** Shorter than this, a black flash or a cut face is a cut in the footage. */
const LEAST_FACE_FRAMES = 6;

/** What is worth knowing before the video is published. Empty if all is well. */
export function describeChecks({ loudness, blackMs, cutWords, cutFaceFrames }: ExportChecks): string[] {
  const seconds = (value: number) => `${Math.max(0.1, Math.round(value * 10) / 10)} s`;
  return [
    ...(loudness === null ? ["No sound could be measured."] : []),
    ...(loudness !== null && loudness < QUIETEST ? [`It is quieter than usual (${loudness} LUFS).`] : []),
    ...(loudness !== null && loudness > LOUDEST ? [`It is louder than usual (${loudness} LUFS).`] : []),
    ...(blackMs > 0 ? [`The picture is black for ${seconds(blackMs / 1000)}.`] : []),
    ...(cutWords > 0 ? [cutWords === 1 ? "A cut goes through one word." : `Cuts go through ${cutWords} words.`] : []),
    ...(cutFaceFrames >= LEAST_FACE_FRAMES ? [`A face is cut by the edge for ${seconds(cutFaceFrames / FPS)}.`] : []),
  ];
}
