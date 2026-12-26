import { buildSchedule, type EdlV1, mapOutputFrameToSourceFrame, quantizeMs, type Schedule, type View } from "@reelchemy/edl";
import { betweenPanes, framePeople, middle, type Pane, type Strip, zoomInto } from "./people.ts";
import { type Box, type Camera, cameraAt, type Layout, moveShare, movingInto, placePicture, type Shots, speakerPassage, type Stage } from "./stage.ts";

/** One picture of the speaker's video in its window. */
export interface Take {
  /** In the window. */
  box: { x: number; y: number; width: number; height: number };
  /** The size at which the video is laid out, before `scale`. */
  size: { width: number; height: number };
  scale: number;
  x: number;
  y: number;
  isBackdrop: boolean;
  /** The people in it with a little air, in the window. Null if nobody is known. */
  people: Box | null;
}
/** A run of source frames that a layer plays. */
export interface Reel {
  sourceStartFrame: number;
  outputStartFrame: number;
  length: number;
}

type FilmEdl = Pick<EdlV1, "meta" | "keepSegments" | "captionStyle" | "speakerFocus" | "views">;

/** Shorter gaps are bridged, so a layer does not load twice in a second. */
const BRIDGE_FRAMES = 30;

/** How close to a window's edge a face may be if nobody knows where it is, in parts of the width. */
const UNKNOWN_ROOM = 0.07;
/** Hair and ears reach further than a face. In parts of the width of the picture. */
const HAIR = 0.04;

/** Slides a window, but never so far that a head in it leaves the picture. */
function slide(window: Camera["window"], shift: number, takes: readonly Take[], width: number): Camera["window"] {
  const faces = takes.filter(({ isBackdrop }) => !isBackdrop).map(({ people }) => people ?? { x: window.width * UNKNOWN_ROOM, width: window.width * (1 - 2 * UNKNOWN_ROOM) });
  const [toEdge, toFace] =
    shift < 0
      ? [window.x, window.x + Math.min(...faces.map(({ x }) => x))]
      : [width - window.x - window.width, width - window.x - Math.max(...faces.map((face) => face.x + face.width))];
  // A window that stays inside the picture cuts nobody, whoever is in it.
  const room = Math.max(0, toEdge, toFace - HAIR * width);
  return { ...window, x: window.x + Math.sign(shift) * Math.round(Math.min(Math.abs(shift), room)) };
}

/** Two lines of a caption, where the user put it. Null if it lies beside the picture. */
function captionStrip({ captionStyle }: FilmEdl, stage: Stage, given: Layout, window: Camera["window"]): Strip {
  // A speaker who turns into the page must not move as well.
  const layout = stage.layouts[given].isHidden ? "speaker" : given;
  if (stage.layouts[layout].caption || layout === "cover") return null;
  const center = layout === "band" ? Math.max(captionStyle.positionY, stage.bandCaption.center) : captionStyle.positionY;
  const middle = (center / 100) * stage.height - window.y;
  const half = captionStyle.fontSize * 1.2;
  return { top: (middle - half) / window.height, bottom: (middle + half) / window.height };
}

/** Plans every frame of the speaker's video, and which layers it needs. */
export function planFilm(edl: FilmEdl, shots: Shots) {
  const schedule: Schedule = buildSchedule(edl.keepSegments);
  const { picture } = edl.meta;
  const starts = (edl.views ?? []).map((view) => quantizeMs(view.startMs));
  const known = new Map<string, Pane[]>();

  /** Before the first and after the last shot, the nearest one counts. */
  const viewAt = (sourceFrame: number): View | undefined => {
    let index = starts.findIndex((start) => start > sourceFrame);
    index = index < 0 ? starts.length - 1 : Math.max(0, index - 1);
    return edl.views?.[index];
  };
  /** How the shot of a frame fills a window that stands still in a layout. */
  const framed = (frame: number, layout: Layout, window: Camera["window"]): Pane[] | null => {
    const view = viewAt(mapOutputFrameToSourceFrame(schedule, frame) ?? 0);
    if (!view || !picture) return null;
    const strip = captionStrip(edl, shots.stage, layout, window);
    const key = [view.id, window.width, window.height, strip?.top, strip?.bottom].join();
    const panes = known.get(key) ?? framePeople(view, picture, window, strip, edl.speakerFocus);
    known.set(key, panes);
    return panes;
  };
  const layoutAt = (index: number) => shots[index]?.layout ?? "speaker";
  const panesAt = (frame: number, window: Camera["window"]): Pane[] | null => {
    const { index, since, isMoving } = movingInto(shots, frame);
    const layout = layoutAt(index);
    const passage = speakerPassage(shots, frame);
    // The old picture stays framed as it was until it is gone.
    if (passage) return framed(frame, passage.isLeaving ? layoutAt(movingInto(shots, since - 1).index) : layout, window);
    if (isMoving && picture) {
      // One picture glides from its old crop to the new one. A crop for every size on the way would jump.
      const from = framed(frame, layoutAt(movingInto(shots, since - 1).index), cameraAt(shots, since - 1).window);
      const to = framed(frame, layout, shots.stage.layouts[layout].speaker);
      if (from?.length === 1 && to?.length === 1) return [betweenPanes(from[0]!, to[0]!, moveShare(frame, since), window, picture)];
    }
    return framed(frame, layout, window);
  };

  /** The window and what is in it. The first picture is always there. */
  const takesAt = (frame: number): Pick<Camera, "window" | "opacity"> & { takes: Take[] } => {
    const camera = cameraAt(shots, frame);
    const { opacity, shift } = camera;
    const panes = panesAt(frame, camera.window);
    const placed = (takes: Take[]) => ({ window: shift ? slide(camera.window, shift, takes, shots.stage.width) : camera.window, opacity, takes });
    if (!panes || !picture) {
      const { width, height } = shots.stage;
      const box = { x: 0, y: 0, width: camera.window.width, height: camera.window.height };
      return placed([{ box, size: { width, height }, isBackdrop: false, people: null, ...placePicture(camera, shots.stage, edl.speakerFocus) }]);
    }
    return placed(panes.map((pane) => takeOf(pane, picture, camera.zoom)));
  };

  /** The shot of the speaker as a page behind the graphics. Null while nobody sees the page. */
  const pageAt = (frame: number): Take | null => {
    const { width, height, theme, layouts } = shots.stage;
    const { window, opacity } = cameraAt(shots, frame);
    if (theme.background.pattern !== "footage" || (opacity === 1 && window.width >= width && window.height >= height)) return null;
    const box = { x: 0, y: 0, width, height };
    const full = layouts.speaker.speaker;
    // As the speaker fills the picture, so that it blurs without a jump.
    const panes = framed(frame, "speaker", full);
    if (!panes || !picture) return { box, size: { width, height }, isBackdrop: false, people: null, ...placePicture({ window: full, zoom: 1 }, shots.stage, edl.speakerFocus) };
    const only = panes.find(({ isBackdrop }) => isBackdrop) ?? (panes.length === 1 ? panes[0] : undefined);
    return takeOf({ box, crop: only?.crop ?? middle(picture, width / height), people: null }, picture);
  };

  /**
   * Where a box of the source is in the picture, if one view of it fills that.
   * Null with several windows or while the speaker is somewhere else.
   */
  const placeAt = (frame: number): ((box: Box) => Box) | null => {
    const { window, takes } = takesAt(frame);
    const [take] = takes;
    const { width, height } = shots.stage;
    if (!picture || !take || takes.length > 1 || take.isBackdrop) return null;
    if (window.width < width || window.height < height || take.box.width < width || take.box.height < height) return null;
    return (box) => ({
      x: window.x + take.box.x + take.x + (box.x / 100) * picture.width * take.scale,
      y: window.y + take.box.y + take.y + (box.y / 100) * picture.height * take.scale,
      width: (box.width / 100) * picture.width * take.scale,
      height: (box.height / 100) * picture.height * take.scale,
    });
  };

  /** What each further layer plays, from the second picture on. */
  const furtherReels = (): Reel[][] =>
    !picture || starts.length === 0 ? [] : collect((frame) => (panesAt(frame, cameraAt(shots, frame).window)?.length ?? 1) - 1);
  /** What the page plays. */
  const pageReels = (): Reel[] => collect((frame) => (pageAt(frame) ? 1 : 0))[0] ?? [];

  /** The parts of the video in which each of several layers is needed. */
  const collect = (countAt: (frame: number) => number): Reel[][] => {
    const layers: Reel[][] = [];
    for (const range of schedule.ranges) {
      const length = range.sourceEndFrame - range.sourceStartFrame;
      const fresh = new Set<number>();
      for (let offset = 0; offset < length; offset += 1) {
        const frame = range.outputStartFrame + offset;
        const count = countAt(frame);
        for (let layer = 0; layer < count; layer += 1) {
          const reels = (layers[layer] ??= []);
          const last = reels.at(-1);
          const gap = last ? frame - (last.outputStartFrame + last.length) : Infinity;
          if (last && fresh.has(layer) && gap <= BRIDGE_FRAMES) last.length = frame + 1 - last.outputStartFrame;
          else reels.push({ sourceStartFrame: range.sourceStartFrame + offset, outputStartFrame: frame, length: 1 });
          fresh.add(layer);
        }
      }
    }
    return layers;
  };
  return { takesAt, placeAt, pageAt, furtherReels, pageReels };
}

function takeOf(pane: Pane, picture: { width: number; height: number }, zoom = 1): Take {
  const { box, people } = pane;
  const crop = zoomInto(pane, zoom);
  const scale = box.width / crop.width;
  const seen = people && { x: box.x + (people.x - crop.x) * scale, y: box.y + (people.y - crop.y) * scale, width: people.width * scale, height: people.height * scale };
  return { box, size: picture, scale, x: -crop.x * scale, y: -crop.y * scale, isBackdrop: pane.isBackdrop ?? false, people: seen };
}
