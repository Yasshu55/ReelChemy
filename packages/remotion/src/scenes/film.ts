import { buildSchedule, type EdlV1, mapOutputFrameToSourceFrame, quantizeMs, type Schedule, type View } from "@reelchemy/edl";
import { framePeople, type Pane, type Strip, zoomInto } from "./people.ts";
import { type Box, type Camera, cameraAt, movingInto, placePicture, type Shots } from "./stage.ts";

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

/** Two lines of a caption, where the user put it. Null if it lies beside the picture. */
function captionStrip({ captionStyle }: FilmEdl, shots: Shots, frame: number, window: Camera["window"]): Strip {
  const { stage } = shots;
  const layout = shots[movingInto(shots, frame).index]?.layout ?? "speaker";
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
  const panesAt = (frame: number, window: Camera["window"]): Pane[] | null => {
    const view = viewAt(mapOutputFrameToSourceFrame(schedule, frame) ?? 0);
    if (!view || !picture) return null;
    const strip = captionStrip(edl, shots, frame, window);
    const key = [view.id, window.width, window.height, strip?.top, strip?.bottom].join();
    const panes = known.get(key) ?? framePeople(view, picture, window, strip, edl.speakerFocus);
    known.set(key, panes);
    return panes;
  };

  /** The window and what is in it. The first picture is always there. */
  const takesAt = (frame: number): { window: Camera["window"]; takes: Take[] } => {
    const camera = cameraAt(shots, frame);
    const { window } = camera;
    const panes = panesAt(frame, window);
    if (!panes || !picture) {
      const { width, height } = shots.stage;
      const box = { x: 0, y: 0, width: window.width, height: window.height };
      return { window, takes: [{ box, size: { width, height }, isBackdrop: false, ...placePicture(camera, shots.stage, edl.speakerFocus) }] };
    }
    return {
      window,
      takes: panes.map((pane) => {
        const crop = zoomInto(pane, camera.zoom);
        const scale = pane.box.width / crop.width;
        return { box: pane.box, size: picture, scale, x: -crop.x * scale, y: -crop.y * scale, isBackdrop: pane.isBackdrop ?? false };
      }),
    };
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
  const furtherReels = (): Reel[][] => {
    const layers: Reel[][] = [];
    if (!picture || starts.length === 0) return layers;
    for (const range of schedule.ranges) {
      const length = range.sourceEndFrame - range.sourceStartFrame;
      const fresh = new Set<number>();
      for (let offset = 0; offset < length; offset += 1) {
        const frame = range.outputStartFrame + offset;
        const count = panesAt(frame, cameraAt(shots, frame).window)?.length ?? 1;
        for (let layer = 0; layer < count - 1; layer += 1) {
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
  return { takesAt, placeAt, furtherReels };
}
