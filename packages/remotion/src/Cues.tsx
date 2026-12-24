import { buildSchedule, type EdlV1, FPS, placeWord, sceneStatus } from "@reelchemy/edl";
import { Html5Audio, Sequence, staticFile } from "remotion";
import { TitleCard } from "./overlays/TitleCard.tsx";

/** How long before it plays a sound starts loading in the Player. */
const PREMOUNT_FRAMES = 30;
/** Sounds of a scene mark a reveal and stay well under the voice. */
const REVEAL_VOLUME = 0.35;

/**
 * Titles and sound effects. Each starts with its word. While that word is
 * removed the cue stays in the edit but is neither seen nor heard, and none
 * runs past the end of the video.
 */
export function Cues({ edl }: { edl: EdlV1 }) {
  const schedule = buildSchedule(edl.keepSegments);
  const startOf = (wordId: string) => {
    const word = edl.words.find(({ id }) => id === wordId);
    return word ? (placeWord(schedule, word)?.startFrame ?? null) : null;
  };
  const status = sceneStatus(edl);
  const reveals = (edl.scenes ?? []).flatMap((scene) => {
    const state = status.get(scene.id);
    if (!state?.active) return [];
    return scene.reveals.flatMap(({ element, part, sound }, index) =>
      sound ? { id: `${scene.id}.${element}.${part}`, type: sound, volume: REVEAL_VOLUME, from: state.revealFrames[index]! } : [],
    );
  });
  const cues = edl.sfx.flatMap(({ id, type, volume, anchorWordId }) => {
    const from = startOf(anchorWordId);
    return from === null ? [] : { id, type, volume, from };
  });
  return (
    <>
      {edl.overlays.map((overlay) => {
        const from = startOf(overlay.anchorWordId);
        if (from === null) return null;
        const wanted = Math.round((overlay.durationMs * FPS) / 1_000);
        return (
          <Sequence
            key={overlay.id}
            from={from}
            durationInFrames={Math.min(wanted, schedule.durationInFrames - from)}
          >
            <TitleCard overlay={overlay} />
          </Sequence>
        );
      })}
      {[...cues, ...reveals].map(({ id, type, volume, from }) => (
        <Sequence
          key={id}
          from={from}
          durationInFrames={schedule.durationInFrames - from}
          premountFor={PREMOUNT_FRAMES}
        >
          <Html5Audio src={staticFile(`sfx/${type}.wav`)} volume={volume} />
        </Sequence>
      ))}
    </>
  );
}
