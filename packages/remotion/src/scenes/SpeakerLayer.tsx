import type { EdlV1 } from "@reelchemy/edl";
import type { ReactNode } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { cameraAt, HEIGHT, placePicture, type Shot, WIDTH } from "./stage.ts";

/**
 * Moves, scales and clips the one video of the speaker. The elements stay the
 * same with and without scenes, so a change of the edit never restarts it.
 */
export function SpeakerLayer({
  shots,
  focus,
  children,
}: {
  shots: readonly Shot[];
  focus: EdlV1["speakerFocus"];
  children: ReactNode;
}) {
  const camera = cameraAt(shots, useCurrentFrame());
  const { window } = camera;
  const { scale, x, y } = placePicture(camera, focus);
  const isFull = window.width === WIDTH && window.height === HEIGHT;
  return (
    <div
      style={{
        position: "absolute",
        left: window.x,
        top: window.y,
        width: window.width,
        height: window.height,
        overflow: "hidden",
        ...(isFull
          ? {}
          : { borderRadius: window.radius, boxShadow: "0 18px 48px rgba(68, 48, 20, 0.22)" }),
      }}
    >
      <div
        style={{
          position: "absolute",
          width: WIDTH,
          height: HEIGHT,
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
