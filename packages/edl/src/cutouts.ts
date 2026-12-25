import { z } from "zod";
import { sceneStatus } from "./scenes.ts";
import type { EdlV1, View } from "./schema.ts";
import { buildSchedule, FPS, quantizeMs } from "./timeline.ts";

/*
 * Which parts of the source need an outline of the people (SPEC.md §7.7).
 * Finding it takes time, so only the scenes with giant words get one.
 */

/** Frames of the source. `endFrame` is exclusive. */
export interface Stretch {
  startFrame: number;
  endFrame: number;
}

/** The layout moves for a moment before and after its scene. */
const MARGIN = 15;
/** Ends lie on this grid, so that a small change of the edit needs no new outline. */
const GRID = 15;

export function giantStretches(edl: Pick<EdlV1, "keepSegments" | "words" | "facts" | "scenes" | "views" | "meta">): Stretch[] {
  const status = sceneStatus(edl);
  const { ranges } = buildSchedule(edl.keepSegments);
  const last = quantizeMs(edl.meta.sourceDurationMs);
  const wanted: Stretch[] = [];
  for (const { id, elements } of edl.scenes ?? []) {
    const state = status.get(id);
    if (!state?.active || !elements.some(({ kind }) => kind === "giant")) continue;
    for (const { sourceStartFrame, sourceEndFrame, outputStartFrame } of ranges) {
      const from = sourceStartFrame + Math.max(0, state.startFrame - outputStartFrame);
      const to = Math.min(sourceEndFrame, sourceStartFrame + state.endFrame - outputStartFrame);
      if (to <= from) continue;
      wanted.push({
        startFrame: Math.max(0, Math.floor((from - MARGIN) / GRID) * GRID),
        endFrame: Math.min(last, Math.ceil((to + MARGIN) / GRID) * GRID),
      });
    }
  }
  const joined: Stretch[] = [];
  for (const stretch of wanted.sort((a, b) => a.startFrame - b.startFrame)) {
    const before = joined.at(-1);
    if (before && stretch.startFrame <= before.endFrame) before.endFrame = Math.max(before.endFrame, stretch.endFrame);
    else joined.push({ ...stretch });
  }
  return joined;
}

/** A part of a stretch in which the same people are at the same places. */
export interface CutoutShot extends Stretch {
  faces: View["faces"];
}

/** The shots of a stretch, without gaps. */
export function shotsIn({ startFrame, endFrame }: Stretch, views: readonly Pick<View, "startMs" | "endMs" | "faces">[]): CutoutShot[] {
  const shots: CutoutShot[] = [];
  let at = startFrame;
  for (const [index, { endMs, faces }] of views.entries()) {
    const end = index === views.length - 1 ? endFrame : Math.min(endFrame, quantizeMs(endMs));
    if (end <= at) continue;
    shots.push({ startFrame: at, endFrame: end, faces });
    at = end;
  }
  return shots.length > 0 ? shots : [{ startFrame, endFrame, faces: [] }];
}

const PercentSchema = z.number().min(0).max(100);
/** One shot in the video that holds the outlines of several stretches, one after the other. */
export const CutoutPartSchema = z.strictObject({
  startFrame: z.int().min(0),
  endFrame: z.int().positive(),
  /** Where it begins in that video. */
  offset: z.int().min(0),
  /** Whether the outline is good enough to put something behind the people. */
  isGood: z.boolean(),
  /** From the hair to the chin, in percent of the picture. Each covers all places of one head. */
  heads: z.array(z.strictObject({ x: PercentSchema, y: PercentSchema, width: PercentSchema, height: PercentSchema })).max(20),
});
export type CutoutPart = z.infer<typeof CutoutPartSchema>;
/** More than this would keep an export waiting for minutes. Later scenes then have their words in front. */
export const MAX_CUTOUT_FRAMES = 60 * FPS;
export function limitStretches(stretches: readonly Stretch[]): Stretch[] {
  let left = MAX_CUTOUT_FRAMES;
  return stretches.filter(({ startFrame, endFrame }) => (left -= endFrame - startFrame) >= 0);
}

/** What is still missing. Parts that follow each other count together. */
export function uncovered(wanted: readonly Stretch[], parts: readonly Stretch[]): Stretch[] {
  const inOrder = [...parts].sort((a, b) => a.startFrame - b.startFrame);
  return wanted.filter(({ startFrame, endFrame }) => {
    let at = startFrame;
    for (const part of inOrder) if (part.startFrame <= at) at = Math.max(at, part.endFrame);
    return at < endFrame;
  });
}
