import type { SceneElement } from "@reelchemy/edl";
import { FPS } from "@reelchemy/edl";
import { Img, OffthreadVideo, Sequence } from "remotion";
import type { ElementProps } from "./element.ts";
import type { AssetFile } from "./Picture.tsx";
import { arrive } from "./stage.ts";

/** It is still drawn for a moment while the next scene arrives. */
const TAIL_FRAMES = 12;

/** Plays from `from` on, and again from its start if the scene is longer. */
function Film({ url, durationMs, from, until }: { url: string; durationMs: number; from: number; until: number }) {
  // One frame less, because the last one can be cut short.
  const length = Math.max(1, Math.floor((durationMs * FPS) / 1_000) - 1);
  const rounds = Math.max(1, Math.ceil((until - from) / length));
  return Array.from({ length: rounds }, (_, round) => (
    <Sequence key={round} layout="none" from={from + round * length} durationInFrames={length}>
      <OffthreadVideo src={url} muted pauseWhenBuffering style={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }} />
    </Sequence>
  ));
}

const TAPE = "rgba(244, 224, 160, 0.86)";

/** Footage or a photo, taped to the paper or filling its whole area. */
export function Clip({ element, file, box, frame, startFrame, endFrame, isReturning, theme, radius = 0 }: ElementProps & {
  element: Extract<SceneElement, { kind: "clip" }>;
  file: AssetFile | undefined;
  /** Of its corners, where it fills a card. */
  radius?: number;
}) {
  if (!file) return null;
  const shown = isReturning ? 1 : arrive(frame, startFrame, 8, endFrame);
  // Closer over the whole scene, so that a still picture lives too.
  const zoom = 1 + 0.07 * Math.min(1, Math.max(0, (frame - startFrame) / Math.max(1, endFrame - startFrame)));
  const inner =
    file.durationMs === undefined ? (
      <Img src={file.url} style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", transform: `scale(${zoom})` }} />
    ) : (
      <Film url={file.url} durationMs={file.durationMs} from={startFrame} until={endFrame + TAIL_FRAMES} />
    );
  if (element.treatment === "full") {
    // Before its word the paper shows. Then it wipes in from the side.
    return (
      <div style={{ position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height, overflow: "hidden", borderRadius: radius, clipPath: shown < 1 ? `inset(0 ${(1 - shown) * 100}% 0 0)` : "none" }}>
        {inner}
      </div>
    );
  }
  const edge = 16;
  const aspect = Math.min(1.7, Math.max(0.8, file.width / file.height));
  const width = Math.min(box.width * 0.92, box.height * 0.9 * aspect);
  const height = width / aspect;
  return (
    <div
      style={{
        position: "absolute",
        left: box.x + (box.width - width) / 2,
        top: box.y + (box.height - height) / 2,
        width,
        height,
        boxSizing: "border-box",
        border: `${edge}px solid #FFFFFF`,
        borderRadius: 8,
        backgroundColor: "#FFFFFF",
        boxShadow: "0 18px 44px rgba(40, 32, 18, 0.26)",
        opacity: Math.min(1, shown * 2),
        transform: `translateY(${(1 - shown) * 70 * theme.motion.rise}px) rotate(${-2.2 * theme.motion.tilt * shown}deg)`,
      }}
    >
      <div style={{ width: "100%", height: "100%", overflow: "hidden", borderRadius: 3 }}>{inner}</div>
      {/* Tape holds what lies crooked. */}
      {theme.motion.tilt > 0 && <div style={{ position: "absolute", left: width * 0.36, top: -edge - 30, width: width * 0.24, height: 48, backgroundColor: TAPE, transform: "rotate(2deg)" }} />}
    </div>
  );
}
