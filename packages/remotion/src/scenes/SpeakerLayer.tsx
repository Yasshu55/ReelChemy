import type { EdlV1 } from "@reelchemy/edl";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type { Theme } from "../theme.ts";
import { planFilm, type Reel, type Take } from "./film.ts";
import type { Box, Shots, Stage } from "./stage.ts";

/** What lies behind a picture that does not fill the window. */
const BLUR = "blur(36px) brightness(0.55)";
/** How far a soft window fades, in shares of its size. */
const FADE = { across: 0.3, down: 0.22 };
/** The same where nobody knows where the face is. */
const NARROW_FADE = 0.07;

/**
 * Fades a window into the page on every side that is not at the edge of the
 * picture. Never over a face: where one is near the side, less of it fades.
 */
export function softEdge(window: Box, { width, height }: Pick<Stage, "width" | "height">, people: readonly Box[]): CSSProperties {
  const fade = (gap: number, wanted: number, room: number) => Math.max(0, Math.min(wanted, gap * 2, room));
  const isKnown = people.length > 0;
  const [across, down] = [window.width * (isKnown ? FADE.across : NARROW_FADE), window.height * (isKnown ? FADE.down : NARROW_FADE)];
  const left = fade(window.x, across, Math.min(...people.map(({ x }) => x)));
  const right = fade(width - window.x - window.width, across, Math.min(...people.map((one) => window.width - one.x - one.width)));
  const top = fade(window.y, down, Math.min(...people.map(({ y }) => y)));
  const bottom = fade(height - window.y - window.height, down, Math.min(...people.map((one) => window.height - one.y - one.height)));
  if (left + right + top + bottom === 0) return {};
  // In steps, because a plain run has a visible edge.
  const run = (from: number, to: number) =>
    [
      ...[0, 0.12, 0.5, 0.88, 1].map((alpha, step) => `rgba(0, 0, 0, ${alpha}) ${((from * step) / 4).toFixed(1)}px`),
      ...[1, 0.88, 0.5, 0.12, 0].map((alpha, step) => `rgba(0, 0, 0, ${alpha}) calc(100% - ${(to * (1 - step / 4)).toFixed(1)}px)`),
    ].join(", ");
  const mask = `linear-gradient(90deg, ${run(left, right)}), linear-gradient(180deg, ${run(top, bottom)})`;
  return { maskImage: mask, WebkitMaskImage: mask, WebkitMaskComposite: "source-in", maskComposite: "intersect" };
}

/**
 * Moves, scales and clips the video of the speaker. The first picture keeps
 * its elements in every layout, so a change of the edit never restarts it. A
 * second person or a blurred background is another picture of the same video,
 * which is there only while it is needed.
 */
export function SpeakerLayer({
  edl,
  shots,
  children,
  play,
}: {
  edl: EdlV1;
  shots: Shots;
  /** The video of the first picture. */
  children: ReactNode;
  /** The video of another picture. */
  play: (reels: readonly Reel[]) => ReactNode;
}) {
  const film = useMemo(() => planFilm(edl, shots), [edl, shots]);
  const further = useMemo(() => film.furtherReels(), [film]);
  const { window, takes, opacity } = film.takesAt(useCurrentFrame());
  const { width, height } = shots.stage;
  const { theme } = shots.stage;
  const isFull = window.width === width && window.height === height;
  return (
    <div
      style={{
        position: "absolute",
        left: window.x,
        top: window.y,
        width: window.width,
        height: window.height,
        overflow: "hidden",
        ...grade(theme),
        ...(opacity < 1 ? { opacity } : {}),
        // The order of the pictures counts only among themselves.
        isolation: "isolate",
        ...(isFull
          ? {}
          : theme.window.edge === "soft"
          ? softEdge(window, shots.stage, takes.flatMap(({ people }) => people ?? []))
          : { borderRadius: window.radius, boxShadow: "0 18px 48px rgba(68, 48, 20, 0.22)" }),
      }}
    >
      <Picture take={takes[0]}>{children}</Picture>
      {further.map((reels, index) => (
        <Picture key={index} take={takes[index + 1]}>{play(reels)}</Picture>
      ))}
    </div>
  );
}

/** The colors of the footage, as the style wants them. */
export function grade({ footage: { saturation, brightness, contrast } }: Theme): CSSProperties {
  const isAsFilmed = saturation === 1 && brightness === 1 && contrast === 1;
  return isAsFilmed ? {} : { filter: `saturate(${saturation}) brightness(${brightness}) contrast(${contrast})` };
}

/** Without a take it waits unseen, so that its video can load. */
export function Picture({ take, children }: { take: Take | undefined; children: ReactNode }) {
  const { box, size, scale, x, y, isBackdrop } = take ?? { box: { x: 0, y: 0, width: 2, height: 2 }, size: { width: 2, height: 2 }, scale: 1, x: 0, y: 0, isBackdrop: false };
  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        top: box.y,
        width: box.width,
        height: box.height,
        overflow: "hidden",
        zIndex: isBackdrop ? 0 : 1,
        ...(take ? {} : { opacity: 0 }),
        // Larger than the window, because a blur fades at its own edge.
        ...(isBackdrop ? { filter: BLUR, transform: "scale(1.12)" } : {}),
      }}
    >
      <div
        style={{
          position: "absolute",
          width: size.width,
          height: size.height,
          ...(scale === 1 && x === 0 && y === 0
            ? {}
            : { transformOrigin: "0 0", transform: `translate(${x}px, ${y}px) scale(${scale})` }),
        }}
      >
        <AbsoluteFill>{children}</AbsoluteFill>
      </div>
    </div>
  );
}
