import { OffthreadVideo, Sequence } from "remotion";
import { TAIL_FRAMES } from "../graphic/contract.ts";
import { filmBox } from "./film-box.ts";
import type { AssetFile } from "./Picture.tsx";
import type { Box } from "./stage.ts";

/** The transparent film of a generated graphic, frame by frame with its scene. */
export function GeneratedFilm({ file, box, startFrame, endFrame }: { file: AssetFile | undefined; box: Box; startFrame: number; endFrame: number }) {
  if (!file) return null;
  const { x, y, width, height } = filmBox(box);
  return (
    <Sequence layout="none" from={startFrame} durationInFrames={endFrame - startFrame + TAIL_FRAMES}>
      <OffthreadVideo src={file.url} transparent muted pauseWhenBuffering style={{ position: "absolute", left: x, top: y, width, height, objectFit: "fill" }} />
    </Sequence>
  );
}
