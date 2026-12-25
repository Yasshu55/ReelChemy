import type { EdlV1 } from "@reelchemy/edl";
import { type ReactNode, useMemo } from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { FOOTAGE_PAGE } from "../theme.ts";
import { planFilm, type Reel } from "./film.ts";
import { Picture } from "./SpeakerLayer.tsx";
import type { Shots } from "./stage.ts";

/**
 * The page of a style whose graphics lie on the speaker's own shot. It is
 * blurred so that nothing in it draws the eye, and dark so that white can be
 * read on whatever was filmed.
 */
export function FootagePage({ edl, shots, play }: { edl: EdlV1; shots: Shots; play: (reels: readonly Reel[]) => ReactNode }) {
  const film = useMemo(() => planFilm(edl, shots), [edl, shots]);
  const reels = useMemo(() => film.pageReels(), [film]);
  const take = film.pageAt(useCurrentFrame());
  const { paper } = shots.stage.theme.colors;
  return (
    <AbsoluteFill style={{ backgroundColor: paper, overflow: "hidden" }}>
      {/* Larger than the picture, because a blur fades at its own edge. */}
      <AbsoluteFill style={{ filter: `blur(30px) saturate(0.7) brightness(${FOOTAGE_PAGE.brightness})`, transform: "scale(1.1)" }}>
        <Picture take={take ?? undefined}>{play(reels)}</Picture>
      </AbsoluteFill>
      <AbsoluteFill style={{ backgroundColor: paper, opacity: FOOTAGE_PAGE.veil }} />
    </AbsoluteFill>
  );
}
