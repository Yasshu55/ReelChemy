import type { TitleOverlay } from "@reelchemy/edl";
import { interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import { FONT_FAMILY } from "../fonts.ts";

const FADE_FRAMES = 6;
const TOP = { top: "14%", center: "45%" } as const;

/** A title at one frame of its own time. Everything follows from its props. */
export function Title({
  overlay,
  frame,
  durationInFrames,
}: {
  overlay: TitleOverlay;
  frame: number;
  durationInFrames: number;
}) {
  const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;
  const entered = interpolate(frame, [0, FADE_FRAMES], [0, 1], clamp);
  // The last frame is still faintly visible, so the title never blinks out.
  const left = interpolate(durationInFrames - frame, [0, FADE_FRAMES], [0, 1], clamp);
  return (
    <div
      dir="auto"
      style={{
        position: "absolute",
        top: TOP[overlay.position],
        left: "7%",
        right: "7%",
        display: "flex",
        justifyContent: "center",
        opacity: Math.min(entered, left),
        transform: `translateY(-50%) scale(${0.9 + 0.1 * entered})`,
      }}
    >
      <div
        style={{
          padding: "0.35em 0.7em",
          borderRadius: "0.35em",
          backgroundColor: "#FFFFFF",
          color: "#0A0A0A",
          fontFamily: FONT_FAMILY,
          fontSize: 64 * overlay.scale,
          fontWeight: 800,
          lineHeight: 1.3,
          textAlign: "center",
          overflowWrap: "anywhere",
          boxShadow: "0 0.15em 0.6em rgba(0, 0, 0, 0.35)",
        }}
      >
        {overlay.text}
      </div>
    </div>
  );
}

/** Draws a title inside its Sequence. */
export function TitleCard({ overlay }: { overlay: TitleOverlay }) {
  const { durationInFrames } = useVideoConfig();
  return (
    <Title
      overlay={overlay}
      frame={useCurrentFrame()}
      durationInFrames={durationInFrames}
    />
  );
}
