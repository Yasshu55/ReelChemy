import type { EdlV1 } from "@reelchemy/edl";
import type { ReactNode } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { cameraAt, placePicture, type Shots } from "./stage.ts";

/**
 * Moves, scales and clips the one video of the speaker. The elements stay the
 * same with and without scenes, so a change of the edit never restarts it.
 */
export function SpeakerLayer({
  shots,
  focus,
  children,
}: {
  shots: Shots;
  focus: EdlV1["speakerFocus"];
  children: ReactNode;
}) {
  const camera = cameraAt(shots, useCurrentFrame());
  const { window } = camera;
  const { width, height } = shots.stage;
  const { scale, x, y } = placePicture(camera, shots.stage, focus);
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
        ...(isFull
          ? {}
          : { borderRadius: window.radius, boxShadow: "0 18px 48px rgba(68, 48, 20, 0.22)" }),
      }}
    >
      <div
        style={{
          position: "absolute",
          width,
          height,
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
