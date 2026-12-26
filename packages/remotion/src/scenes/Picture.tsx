import type { SceneElement } from "@reelchemy/edl";
import { Img } from "remotion";
import type { ElementProps } from "./element.ts";
import { PaperStack } from "./PaperStack.tsx";
import { arrive } from "./stage.ts";

/** A picture of the project, ready to draw. The size is that of the file. */
export interface AssetFile {
  url: string;
  width: number;
  height: number;
  /** Only for moving pictures. */
  durationMs?: number;
  /** Whom to name for a file of a library. */
  credit?: string;
}
/** By asset ID. */
export type AssetFiles = Readonly<Record<string, AssetFile>>;

/** A picture that the creator uploaded. Never cut off, so nothing is hidden. */
export function Picture({
  element,
  file,
  ...props
}: ElementProps & {
  element: Extract<SceneElement, { kind: "asset" }>;
  /** Undefined while it is missing. The editor says so, and an export refuses. */
  file: AssetFile | undefined;
}) {
  const { box, frame, startFrame, endFrame, theme: { colors, motion } } = props;
  if (element.treatment === "stack") {
    return (
      <PaperStack
        {...props}
        {...(file
          ? {
              aspect: file.width / file.height,
              picture: <Img src={file.url} style={{ display: "block", width: "100%", height: "100%", borderRadius: 4 }} />,
            }
          : {})}
      />
    );
  }
  if (!file) return null;
  const edge = 14;
  const scale = Math.min((box.width - 2 * edge) / file.width, (box.height - 2 * edge) / file.height) * 0.97;
  const [width, height] = [file.width * scale, file.height * scale];
  const shown = arrive(frame, startFrame, 9, endFrame);
  return (
    <div
      style={{
        position: "absolute",
        left: box.x + (box.width - width) / 2 - edge,
        top: box.y + (box.height - height) / 2 - edge,
        width: width + 2 * edge,
        height: height + 2 * edge,
        boxSizing: "border-box",
        padding: edge,
        borderRadius: 24,
        backgroundColor: colors.sheet,
        boxShadow: "0 18px 48px rgba(68, 48, 20, 0.22)",
        opacity: shown,
        transform: `translateY(${(1 - shown) * 60 * motion.rise}px) rotate(${-1.5 * motion.tilt * shown}deg)`,
      }}
    >
      <Img src={file.url} style={{ display: "block", width, height, borderRadius: 12 }} />
    </div>
  );
}
