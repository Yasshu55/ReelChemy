import { buildSchedule, type EdlV1, FPS, placeWord } from "@reelchemy/edl";
import { Sequence } from "remotion";
import { TitleCard } from "./TitleCard.tsx";

/**
 * Every title, from its word on. While that word is removed the title stays in
 * the edit but is not seen, and none runs past the end of the video.
 */
export function Titles({ edl }: { edl: EdlV1 }) {
  const schedule = buildSchedule(edl.keepSegments);
  return (
    <>
      {edl.overlays.map((overlay) => {
        const word = edl.words.find(({ id }) => id === overlay.anchorWordId);
        const place = word ? placeWord(schedule, word) : null;
        if (!place) return null;
        const wanted = Math.round((overlay.durationMs * FPS) / 1_000);
        return (
          <Sequence
            key={overlay.id}
            from={place.startFrame}
            durationInFrames={Math.min(wanted, schedule.durationInFrames - place.startFrame)}
          >
            <TitleCard overlay={overlay} />
          </Sequence>
        );
      })}
    </>
  );
}
