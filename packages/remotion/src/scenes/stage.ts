import { buildSchedule, type EdlV1, FORMATS, formatOf, type Scene, sceneStatus, STYLE_LAYOUTS, type StyleBox, StyleSchema, type Transition, type VideoFormat } from "@reelchemy/edl";
import { hasPanel, ORIGINAL, type Theme, themeIn, themeOfTiles } from "../theme.ts";

/*
 * Where everything is at a frame (SPEC.md §7.7). All of it is worked out from
 * the edit and the frame number, so a seek and an export give the same picture.
 */

/** A change of layout. */
export const MOVE_FRAMES = 10;
/** It starts before the first word of its scene, so that word finds its place clear. */
const LEAD_FRAMES = 7;
/** Everything holds still this long before it leaves. */
export const HOLD_FRAMES = 12;
const PUNCH_FRAMES = 6;
/** How far the speaker slides, in parts of the width of the picture. */
const SLIDE = 0.14;
/** How much closer the picture of the speaker comes in a zoom. */
const ZOOM = 0.3;

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
/** Boxes in percent of a picture. */
const sharesOf =
  ({ width, height }: { width: number; height: number }) =>
  (left: number, top: number, right: number, bottom: number): Box => ({
    x: (left / 100) * width,
    y: (top / 100) * height,
    width: ((right - left) / 100) * width,
    height: ((bottom - top) / 100) * height,
  });

export type Layout = Scene["layout"];
export interface LayoutPlan {
  /** The window of the speaker, with the radius of its corners. */
  speaker: Box & { radius: number };
  /** The speaker fills the picture, but only as the blurred page. */
  isHidden: boolean;
  /** For the graphics. A sheet can have other colors than the page. */
  theme: Theme;
  /** For graphics that are made of small cards. */
  tiles: Theme;
  graphic: Box;
  /** The card behind the graphic, if the style has one. */
  panel: (Box & { radius: number }) | null;
  /** Null where the caption lies on footage. Then the user chooses. */
  caption: { center: number; height: number } | null;
}

/** Everything about a place that depends on the format. */
export interface Stage {
  format: VideoFormat;
  theme: Theme;
  width: number;
  height: number;
  layouts: Record<Layout, LayoutPlan>;
  /** Where a full clip goes in the band. */
  bandArea: Box;
  /** Where a caption goes beside footage in the band. */
  bandCaption: { /** At least this far down, in percent. */ center: number; left: number; right: number };
  /** A card lies below the caption of the speaker, or above it if that is low. */
  cardArea: (captionY: number) => Box;
}

const upright = sharesOf(FORMATS.vertical);
const wide = sharesOf(FORMATS.horizontal);

/** The usual places. A style may move them. */
type Places = Omit<Stage, "theme" | "layouts"> & { layouts: Record<Layout, Omit<LayoutPlan, "panel" | "isHidden" | "theme" | "tiles">> };

/** Measured on the reference videos, then moved clear of the captions. */
const VERTICAL: Places = {
  format: "vertical",
  ...FORMATS.vertical,
  layouts: {
    speaker: { speaker: { ...upright(0, 0, 100, 100), radius: 0 }, graphic: upright(6, 8, 94, 22), caption: null },
    split: {
      speaker: { ...upright(15, 58.5, 85, 90), radius: 44 },
      graphic: upright(6, 6, 94, 41.5),
      caption: { center: 50.5, height: 240 },
    },
    corner: {
      speaker: { ...upright(6, 71.5, 37, 93.5), radius: 40 },
      graphic: upright(6, 8, 94, 55),
      caption: { center: 62.5, height: 220 },
    },
    // Below the picture, where nobody sees it. The video goes on.
    graphic: {
      speaker: { ...upright(15, 104, 85, 135.5), radius: 44 },
      graphic: upright(6, 8, 94, 70),
      caption: { center: 81, height: 280 },
    },
    // Edge to edge above, and the speaker as wide as the picture.
    band: { speaker: { ...upright(0, 38, 100, 100), radius: 0 }, graphic: upright(6, 6, 94, 35.5), caption: null },
    // Footage over everything. The speaker waits below.
    cover: { speaker: { ...upright(15, 104, 85, 135.5), radius: 44 }, graphic: upright(0, 0, 100, 100), caption: null },
  },
  bandArea: upright(0, 0, 100, 38),
  bandCaption: { center: 84, left: 6, right: 6 },
  cardArea: (captionY) => (captionY <= 76 ? upright(6, 84.5, 94, 94) : upright(6, 8, 94, 18)),
};

/** The same layouts for a wide picture. The graphic is beside the speaker, not above. */
const HORIZONTAL: Places = {
  format: "horizontal",
  ...FORMATS.horizontal,
  layouts: {
    speaker: { speaker: { ...wide(0, 0, 100, 100), radius: 0 }, graphic: wide(5, 8, 95, 26), caption: null },
    split: {
      speaker: { ...wide(59, 9, 95.5, 77), radius: 40 },
      graphic: wide(4.5, 9, 56, 77),
      caption: { center: 88, height: 170 },
    },
    corner: {
      speaker: { ...wide(76, 9, 95.5, 43), radius: 34 },
      graphic: wide(4.5, 9, 73, 77),
      caption: { center: 88, height: 170 },
    },
    graphic: {
      speaker: { ...wide(59, 104, 95.5, 172), radius: 40 },
      graphic: wide(10, 8, 90, 77),
      caption: { center: 88, height: 170 },
    },
    band: { speaker: { ...wide(50, 0, 100, 100), radius: 0 }, graphic: wide(4, 10, 46, 90), caption: null },
    cover: { speaker: { ...wide(59, 104, 95.5, 172), radius: 40 }, graphic: wide(0, 0, 100, 100), caption: null },
  },
  bandArea: wide(0, 0, 50, 100),
  // On the speaker's half, because the other one can be paper.
  bandCaption: { center: 85, left: 52.5, right: 2.5 },
  cardArea: (captionY) => (captionY <= 70 ? wide(5, 79, 60, 95) : wide(5, 8, 60, 24)),
};

const PLACES: Record<VideoFormat, Places> = { vertical: VERTICAL, horizontal: HORIZONTAL };

const wholePixels = ({ x, y, width, height }: Box): Box => {
  const [left, top] = [Math.round(x), Math.round(y)];
  return { x: left, y: top, width: Math.round(x + width) - left, height: Math.round(y + height) - top };
};

function buildStage(format: VideoFormat, theme: Theme): Stage {
  const usual = PLACES[format];
  const share = sharesOf(FORMATS[format]);
  const at = (box: StyleBox) => share(...box);
  const changes = theme.layouts[format];
  const { panel } = theme.graphics;
  const planOf = (layout: Layout): LayoutPlan => {
    const [plan, change] = [usual.layouts[layout], changes[layout]];
    // A page of footage is the same shot, so it blurs where it is.
    const isHidden = theme.background.pattern === "footage" && (layout === "graphic" || layout === "cover");
    const wanted = isHidden ? usual.layouts.speaker.speaker : change?.speaker ? { ...at(change.speaker), radius: 44 } : plan.speaker;
    // Between two pixels, a soft window would end in a thin line.
    const speaker = theme.window.edge === "soft" ? { ...wanted, ...wholePixels(wanted) } : wanted;
    // A window from edge to edge has no corners.
    const isWindow = speaker.x > 0 && speaker.x + speaker.width < usual.width;
    // Neither has one that a style puts at the edge of the picture.
    const usualRadius = isHidden || (change?.speaker && !isWindow) ? 0 : plan.speaker.radius;
    const edge = change?.graphic ? at(change.graphic) : plan.graphic;
    const isCard = panel !== null && hasPanel(theme, layout);
    const inset = isCard ? panel.padding : 0;
    return {
      speaker: { ...speaker, radius: isWindow ? (theme.window.radius ?? speaker.radius) : usualRadius },
      isHidden,
      theme: themeIn(theme, layout),
      tiles: themeOfTiles(themeIn(theme, layout)),
      graphic: { x: edge.x + inset, y: edge.y + inset, width: edge.width - 2 * inset, height: edge.height - 2 * inset },
      panel: isCard ? { ...edge, radius: panel.radius } : null,
      caption: change?.caption ?? plan.caption,
    };
  };
  const layouts = Object.fromEntries(STYLE_LAYOUTS.map((layout) => [layout, planOf(layout)])) as Record<Layout, LayoutPlan>;
  const card = changes.speaker?.card;
  return {
    ...usual,
    theme,
    layouts,
    bandArea: layouts.band.panel ?? usual.bandArea,
    cardArea: card ? () => at(card) : usual.cardArea,
  };
}

export const STAGES: Record<VideoFormat, Stage> = {
  vertical: buildStage("vertical", ORIGINAL),
  horizontal: buildStage("horizontal", ORIGINAL),
};
const built = new WeakMap<Theme, Partial<Record<VideoFormat, Stage>>>();

/** Where everything goes in a format and a style. */
export function stageOf(meta: Pick<EdlV1["meta"], "width" | "height">, theme: Theme = ORIGINAL): Stage {
  const format = formatOf(meta);
  if (theme === ORIGINAL) return STAGES[format];
  const stages = built.get(theme) ?? {};
  built.set(theme, stages);
  // A saved video can have a style from before it had all of its parts.
  return (stages[format] ??= buildStage(format, StyleSchema.parse(theme)));
}

/** Whether the speaker fills the picture between scenes, or stays in a window on the paper. */
export const speakerFills = ({ layouts: { speaker }, width, height }: Stage) =>
  speaker.speaker.x <= 0 && speaker.speaker.y <= 0 && speaker.speaker.width >= width && speaker.speaker.height >= height;
/** What lies behind a text of the speaker layout. */
export const speakerSurface = ({ layouts }: Stage) => (layouts.speaker.caption ? ("paper" as const) : ("footage" as const));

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
/** The shots of one video, with the stage they play on. */
export type Shots = readonly Shot[] & { stage: Stage };

export type StageEdl = Pick<EdlV1, "meta" | "keepSegments" | "words" | "facts" | "scenes" | "style">;

/** Every shot in order. A scene that no longer holds leaves the speaker. */
export function getShots(edl: StageEdl): Shots {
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
  return Object.assign(shots, { stage: stageOf(edl.meta, edl.style) });
}

export const shotIndexAt = (shots: readonly Shot[], frame: number) =>
  shots.findIndex(({ startFrame, endFrame }) => frame >= startFrame && frame < endFrame);

const clamp = (value: number) => Math.min(1, Math.max(0, value));
// As Remotion's Easing. Written here, because the server checks styles with this
// file, where the parts of Remotion that need a browser's React do not load.
const cubic = (value: number) => value * value * value;
const glide = (value: number) => (value < 0.5 ? cubic(value * 2) / 2 : 1 - cubic((1 - value) * 2) / 2);
const settle = (value: number) => 1 - cubic(1 - value);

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
  /** Below 1 while the speaker turns into the page. */
  opacity: number;
  /** How far a slide would move the window. The film goes only as far as no face leaves the picture. */
  shift?: number;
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

/** How the scene of a shot begins, if it names a way. */
export const transitionOf = (shot: Shot | undefined): Transition | undefined => shot?.scene?.transition;

/** When the move into a shot begins. A video never opens with one. */
function moveStart(shots: readonly Shot[], index: number): number {
  const { startFrame } = shots[index]!;
  if (index === 0 || startFrame < MOVE_FRAMES) return -Infinity;
  if (transitionOf(shots[index]) === "cut") return startFrame;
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
  return { index, since, isMoving: frame < since + MOVE_FRAMES - 1 && transitionOf(shots[index]) !== "cut" };
}

/** A fade, a slide or a zoom on its way. First the old picture leaves, then the new one arrives. */
export interface Passage {
  name: Exclude<Transition, "cut">;
  isLeaving: boolean;
  /** How much of the picture that is leaving or arriving is there, from 0 to 1. */
  seen: number;
}
export function passageAt(shots: readonly Shot[], frame: number): Passage | null {
  const { index, since, isMoving } = movingInto(shots, frame);
  const name = transitionOf(shots[index]);
  if (!isMoving || !name || name === "cut") return null;
  const step = (2 * (frame - since + 1)) / MOVE_FRAMES;
  return step <= 1 ? { name, isLeaving: true, seen: 1 - step } : { name, isLeaving: false, seen: settle(step - 1) };
}

const isSameBox = (a: Box, b: Box) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
/** The same for the speaker, who stays if the window does. */
export function speakerPassage(shots: Shots, frame: number): Passage | null {
  const passage = passageAt(shots, frame);
  if (!passage) return null;
  const { index, since } = movingInto(shots, frame);
  return isSameBox(cameraAt(shots, since - 1).window, shots.stage.layouts[shots[index]!.layout].speaker) ? null : passage;
}

/** How far a move is that began at `since`, from 0 to 1. */
export const moveShare = (frame: number, since: number) => glide((frame - since + 1) / MOVE_FRAMES);

/** Where the speaker is. A move starts from wherever the picture was. */
export function cameraAt(shots: Shots, frame: number): Camera {
  const { layouts } = shots.stage;
  const { index, since, isMoving } = movingInto(shots, frame);
  const shot = shots[index];
  if (!shot) return { window: layouts.speaker.speaker, zoom: 1, opacity: 1 };
  const goal = { window: layouts[shot.layout].speaker, zoom: zoomAt(shot, frame), opacity: layouts[shot.layout].isHidden ? 0 : 1 };
  if (!isMoving) return goal;
  const moved = moveShare(frame, since);
  const from = cameraAt(shots, since - 1);
  const passage = speakerPassage(shots, frame);
  if (passage) {
    // The window never travels from one place to the other, so it cannot cut a face on the way.
    const { window, zoom, opacity } = passage.isLeaving ? from : goal;
    const gone = 1 - passage.seen;
    return {
      window,
      zoom: passage.name === "zoom" ? zoom * (1 + ZOOM * gone) : zoom,
      opacity: opacity * passage.seen,
      ...(passage.name === "slide" ? { shift: (passage.isLeaving ? -1 : 1) * SLIDE * shots.stage.width * gone } : {}),
    };
  }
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
    opacity: mix(from.opacity, goal.opacity),
  };
}

/** The card behind the graphics. It grows from one layout into the next, like the window. */
export function panelAt(shots: Shots, frame: number): (NonNullable<LayoutPlan["panel"]> & { opacity: number }) | null {
  const { layouts } = shots.stage;
  const { index, since, isMoving } = movingInto(shots, frame);
  const shot = shots[index];
  if (!shot || !shots.stage.theme.graphics.panel) return null;
  const goal = layouts[shot.layout].panel;
  if (!isMoving) return goal && { ...goal, opacity: 1 };
  const moved = moveShare(frame, since);
  const from = panelAt(shots, since - 1);
  const passage = passageAt(shots, frame);
  if (passage && !(from && goal && isSameBox(from, goal))) {
    if (passage.isLeaving) return from && { ...from, opacity: from.opacity * passage.seen };
    return goal && { ...goal, opacity: passage.seen };
  }
  if (!from) return goal && { ...goal, opacity: moved };
  if (!goal) return { ...from, opacity: from.opacity * (1 - moved) };
  const mix = (a: number, b: number) => a + (b - a) * moved;
  return {
    x: mix(from.x, goal.x),
    y: mix(from.y, goal.y),
    width: mix(from.width, goal.width),
    height: mix(from.height, goal.height),
    radius: goal.radius,
    opacity: mix(from.opacity, 1),
  };
}

/** A face is above the middle of a picture that someone took of themself. */
const DEFAULT_FOCUS = { x: 50, y: 35 };

/**
 * Places the full picture in its window: large enough to fill it, with the
 * speaker in the middle as far as the edges of the picture allow.
 */
export function placePicture(
  { window, zoom }: Pick<Camera, "window" | "zoom">,
  { width, height }: Pick<Stage, "width" | "height">,
  focus: EdlV1["speakerFocus"] = DEFAULT_FOCUS,
) {
  const scale = Math.max(window.width / width, window.height / height) * zoom;
  const along = (length: number, picture: number, at: number) =>
    Math.min(0, Math.max(length - picture * scale, length / 2 - (at / 100) * picture * scale));
  return { scale, x: along(window.width, width, focus.x), y: along(window.height, height, focus.y) };
}

/** What is behind a point of the picture. */
export function surfaceAt({ window, opacity }: Camera, x: number, y: number) {
  const isInside = x >= window.x && x <= window.x + window.width && y >= window.y && y <= window.y + window.height;
  return isInside && opacity >= 0.5 ? ("footage" as const) : ("paper" as const);
}
