import type { EdlV1 } from "@reelchemy/edl";
import { type ReactNode, useMemo } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { planFilm, type Reel, type Take } from "./film.ts";
import type { Shots } from "./stage.ts";

/** What lies behind a picture that does not fill the window. */
const BLUR = "blur(36px) brightness(0.55)";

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
  const { window, takes } = film.takesAt(useCurrentFrame());
  const { width, height } = shots.stage;
  const { saturation, brightness, contrast } = shots.stage.theme.footage;
  const isAsFilmed = saturation === 1 && brightness === 1 && contrast === 1;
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
        ...(isAsFilmed ? {} : { filter: `saturate(${saturation}) brightness(${brightness}) contrast(${contrast})` }),
        // The order of the pictures counts only among themselves.
        isolation: "isolate",
        ...(isFull
          ? {}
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
