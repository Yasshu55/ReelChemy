import { buildSchedule, type EdlV1, type Scene, sceneStatus } from "@reelchemy/edl";
import { Easing } from "remotion";

/*
 * Where everything is at a frame (SPEC.md §7.7). All of it is worked out from
 * the edit and the frame number, so a seek and an export give the same picture.
 */

export const WIDTH = 1080;
export const HEIGHT = 1920;
/** A change of layout. */
export const MOVE_FRAMES = 10;
/** It starts before the first word of its scene, so that word finds its place clear. */
const LEAD_FRAMES = 7;
/** Everything holds still this long before it leaves. */
export const HOLD_FRAMES = 12;
const PUNCH_FRAMES = 6;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
const share = (left: number, top: number, right: number, bottom: number): Box => ({
  x: (left / 100) * WIDTH,
  y: (top / 100) * HEIGHT,
  width: ((right - left) / 100) * WIDTH,
  height: ((bottom - top) / 100) * HEIGHT,
});

type Layout = Scene["layout"];
export interface LayoutPlan {
  /** The window of the speaker, with the radius of its corners. */
  speaker: Box & { radius: number };
  graphic: Box;
  /** Null where the caption lies on footage. Then the user chooses. */
  caption: { center: number; height: number } | null;
}

/** Measured on the reference videos, then moved clear of the captions. */
export const LAYOUTS: Record<Layout, LayoutPlan> = {
  speaker: { speaker: { ...share(0, 0, 100, 100), radius: 0 }, graphic: share(6, 8, 94, 22), caption: null },
  split: {
    speaker: { ...share(15, 58.5, 85, 90), radius: 44 },
    graphic: share(6, 6, 94, 41.5),
    caption: { center: 50.5, height: 240 },
  },
  corner: {
    speaker: { ...share(6, 71.5, 37, 93.5), radius: 40 },
    graphic: share(6, 8, 94, 55),
    caption: { center: 62.5, height: 220 },
  },
  // Below the picture, where nobody sees it. The video goes on.
  graphic: {
    speaker: { ...share(15, 104, 85, 135.5), radius: 44 },
    graphic: share(6, 8, 94, 70),
    caption: { center: 81, height: 280 },
  },
  // Edge to edge above, and the speaker as wide as the picture.
  band: { speaker: { ...share(0, 38, 100, 100), radius: 0 }, graphic: share(6, 6, 94, 35.5), caption: null },
  // Footage over everything. The speaker waits below.
  cover: { speaker: { ...share(15, 104, 85, 135.5), radius: 44 }, graphic: share(0, 0, 100, 100), caption: null },
};
/** Where a full clip goes in the band. */
export const BAND_AREA: Box = share(0, 0, 100, 38);
/** A card lies below the caption of the speaker, or above it if that is low. */
export const cardArea = (captionY: number): Box => (captionY <= 76 ? share(6, 84.5, 94, 94) : share(6, 8, 94, 18));

/** A stretch of the video with one layout. Together they cover all of it. */
export interface Shot {
  startFrame: number;
  /** Exclusive. */
  endFrame: number;
  layout: Layout;
  /** Null between scenes, where the speaker fills the picture. */
  scene: Scene | null;
  framingFrame: number;
  revealFrames: number[];
}

export type StageEdl = Pick<EdlV1, "keepSegments" | "words" | "facts" | "scenes">;

/** Every shot in order. A scene that no longer holds leaves the speaker. */
export function getShots(edl: StageEdl): Shot[] {
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  const status = sceneStatus(edl);
  const shots: Shot[] = [];
  const fill = (until: number) => {
    const startFrame = shots.at(-1)?.endFrame ?? 0;
    if (until <= startFrame) return;
    shots.push({ startFrame, endFrame: until, layout: "speaker", scene: null, framingFrame: startFrame, revealFrames: [] });
  };
  for (const scene of edl.scenes ?? []) {
    const state = status.get(scene.id);
    if (!state?.active) continue;
    fill(state.startFrame);
    const { startFrame, endFrame, framingFrame, revealFrames } = state;
    shots.push({ startFrame, endFrame, layout: scene.layout, scene, framingFrame, revealFrames });
  }
  fill(durationInFrames);
  return shots;
}

export const shotIndexAt = (shots: readonly Shot[], frame: number) =>
  shots.findIndex(({ startFrame, endFrame }) => frame >= startFrame && frame < endFrame);

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const glide = Easing.inOut(Easing.cubic);
const settle = Easing.out(Easing.cubic);

/**
 * How far an arrival is, from 0 to 1. Visible from its first frame. Shortened
 * near the end of its scene, so that it still holds before it leaves.
 */
export function arrive(frame: number, from: number, wanted: number, leaves = Infinity): number {
  if (frame < from) return 0;
  const length = Math.min(wanted, leaves - HOLD_FRAMES - from);
  return length <= 1 ? 1 : settle(clamp((frame - from + 1) / length));
}

export interface Camera {
  window: Box & { radius: number };
  /** Of the picture inside the window. */
  zoom: number;
}

function zoomAt({ scene, framingFrame, endFrame }: Shot, frame: number): number {
  if (scene?.framing.move === "push_in") {
    return 1 + 0.05 * clamp((frame - framingFrame) / Math.max(1, endFrame - 1 - framingFrame));
  }
  if (scene?.framing.move === "punch_in" && frame >= framingFrame) {
    return 1 + 0.08 * settle(clamp((frame - framingFrame + 1) / PUNCH_FRAMES));
  }
  return 1;
}

/** When the move into a shot begins. A video never opens with one. */
function moveStart(shots: readonly Shot[], index: number): number {
  const { startFrame } = shots[index]!;
  if (index === 0 || startFrame < MOVE_FRAMES) return -Infinity;
  return Math.max(startFrame - LEAD_FRAMES, shots[index - 1]!.startFrame + 1);
}

/** When the picture starts to move, for every change of layout. */
export const layoutMoves = (shots: readonly Shot[]) =>
  shots.flatMap(({ layout }, index) => (index > 0 && layout !== shots[index - 1]!.layout ? moveStart(shots, index) : []));

/** When a shot begins to give way to the next one. */
export const leaveFrame = (shots: readonly Shot[], { startFrame, endFrame }: Shot) =>
  layoutMoves(shots).find((frame) => frame > startFrame && frame <= endFrame) ?? endFrame;

/** Footage this soon after the start of its scene is there from the move on. */
const OPENING_FRAMES = 15;

/** Whether a scene opens on footage that fills its area. Otherwise the page would be empty. */
export function opensOnFootage({ scene, layout, startFrame, revealFrames }: Shot): boolean {
  const first = scene?.elements[0];
  if ((layout !== "band" && layout !== "cover") || first?.kind !== "clip" || first.treatment !== "full") return false;
  const at = scene!.reveals.findIndex(({ element }) => element === 0);
  return (revealFrames[at] ?? startFrame) - startFrame <= OPENING_FRAMES;
}

/** The shot whose layout is in place or on its way, and the frame its move began. */
export function movingInto(shots: readonly Shot[], frame: number) {
  const now = shotIndexAt(shots, frame);
  const index = now >= 0 && now + 1 < shots.length && frame >= moveStart(shots, now + 1) ? now + 1 : now;
  const since = index < 0 ? -Infinity : moveStart(shots, index);
  return { index, since, isMoving: frame < since + MOVE_FRAMES - 1 };
}

/** Where the speaker is. A move starts from wherever the picture was. */
export function cameraAt(shots: readonly Shot[], frame: number): Camera {
  const { index, since, isMoving } = movingInto(shots, frame);
  const shot = shots[index];
  if (!shot) return { window: LAYOUTS.speaker.speaker, zoom: 1 };
  const goal = { window: LAYOUTS[shot.layout].speaker, zoom: zoomAt(shot, frame) };
  if (!isMoving) return goal;
  const moved = glide((frame - since + 1) / MOVE_FRAMES);
  const from = cameraAt(shots, since - 1);
  const mix = (a: number, b: number) => a + (b - a) * moved;
  return {
    window: {
      x: mix(from.window.x, goal.window.x),
      y: mix(from.window.y, goal.window.y),
      width: mix(from.window.width, goal.window.width),
      height: mix(from.window.height, goal.window.height),
      radius: mix(from.window.radius, goal.window.radius),
    },
    zoom: mix(from.zoom, goal.zoom),
  };
}

/** A face is above the middle of a picture that someone took of themself. */
const DEFAULT_FOCUS = { x: 50, y: 35 };

/**
 * Places the full picture in its window: large enough to fill it, with the
 * speaker in the middle as far as the edges of the picture allow.
 */
export function placePicture({ window, zoom }: Camera, focus: EdlV1["speakerFocus"] = DEFAULT_FOCUS) {
  const scale = Math.max(window.width / WIDTH, window.height / HEIGHT) * zoom;
  const along = (length: number, picture: number, at: number) =>
    Math.min(0, Math.max(length - picture * scale, length / 2 - (at / 100) * picture * scale));
  return { scale, x: along(window.width, WIDTH, focus.x), y: along(window.height, HEIGHT, focus.y) };
}

/** What is behind a point of the picture. */
export function surfaceAt({ window }: Camera, x: number, y: number) {
  const isInside = x >= window.x && x <= window.x + window.width && y >= window.y && y <= window.y + window.height;
  return isInside ? ("footage" as const) : ("paper" as const);
}
