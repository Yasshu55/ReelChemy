import { buildSchedule, type EdlV1, FPS, usedAssets } from "@reelchemy/edl";
import { Sequence } from "remotion";
import { FONT_FAMILY } from "../fonts.ts";
import type { AssetFiles } from "../scenes/Picture.tsx";

const SECONDS = 4;

/** Everybody whose file the video shows, once each. */
export function creditText(edl: EdlV1, assets: AssetFiles | undefined): string {
  const names = usedAssets(edl).flatMap(({ assetId }) => assets?.[assetId]?.credit ?? []);
  return [...new Set(names)].join("  ·  ");
}

/**
 * Small, over the last seconds, and only if the user switched it on (SPEC.md
 * §6.8). At the top, because captions can be as low as the bottom edge.
 */
export function Credits({ edl, assets }: { edl: EdlV1; assets: AssetFiles | undefined }) {
  const text = edl.showCredits ? creditText(edl, assets) : "";
  if (!text) return null;
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  const length = Math.min(durationInFrames, SECONDS * FPS);
  return (
    <Sequence from={durationInFrames - length} durationInFrames={length}>
      <div
        dir="auto"
        style={{
          position: "absolute", top: "2.5%", left: "5%", right: "5%", maxHeight: "30%", overflow: "hidden",
          textAlign: "center", fontFamily: FONT_FAMILY, fontWeight: 600,
          // Many names still have to fit.
          fontSize: text.length > 500 ? 17 : 24, lineHeight: 1.45, overflowWrap: "anywhere",
        }}
      >
        <span style={{ padding: "0.15em 0.5em", borderRadius: "0.3em", backgroundColor: "rgba(0, 0, 0, 0.62)", color: "#FFFFFF", boxDecorationBreak: "clone", WebkitBoxDecorationBreak: "clone" }}>{text}</span>
      </div>
    </Sequence>
  );
}
