import { buildSchedule, type EdlV1 } from "@reelchemy/edl";
import { AbsoluteFill, Html5Audio, OffthreadVideo, Sequence } from "remotion";
import { CaptionLayer } from "./captions/CaptionLayer.tsx";
import { Cues } from "./Cues.tsx";

/** A type, not an interface: Remotion needs props assignable to a record. */
export type TalkingHeadProps = {
  edl: EdlV1;
  /** The silent master.mp4. */
  videoUrl: string;
  /** The WAV from buildAudioTrack for this same edl, not the source audio. */
  audioUrl: string;
};

/** How long before a cut its next part starts loading in the Player. */
const PREMOUNT_FRAMES = 30;

/**
 * Aims slightly inside each source frame instead of at its exact start. Chrome
 * drops everything below a microsecond when it seeks, so an exact start can
 * land in the frame before it, and after a cut that is a removed frame.
 */
const INSIDE_FRAME = 0.01;

/** Size and length for both the Player and the export. */
export function getVideoMetadata({ keepSegments, meta }: EdlV1) {
  return {
    durationInFrames: buildSchedule(keepSegments).durationInFrames,
    fps: meta.fps,
    width: meta.width,
    height: meta.height,
  };
}

/** The one video that both the Player and the export draw (SPEC.md §7.4). */
export function TalkingHeadComp({ edl, videoUrl, audioUrl }: TalkingHeadProps) {
  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {buildSchedule(edl.keepSegments).ranges.map((range) => {
        const durationInFrames = range.sourceEndFrame - range.sourceStartFrame;
        return (
          <Sequence
            // The source position, so an edit elsewhere keeps this one loaded.
            key={range.sourceStartFrame}
            from={range.outputStartFrame}
            durationInFrames={durationInFrames}
            premountFor={PREMOUNT_FRAMES}
          >
            <OffthreadVideo
              src={videoUrl}
              muted
              trimBefore={range.sourceStartFrame + INSIDE_FRAME}
              durationInFrames={durationInFrames}
              pauseWhenBuffering
              // Fills 9:16 and crops the rest evenly, so wide clips lose their
              // sides instead of getting black bars.
              style={{ width: "100%", height: "100%", objectFit: "cover" }}
            />
          </Sequence>
        );
      })}
      <CaptionLayer edl={edl} />
      <Cues edl={edl} />
      {/* Outside the cuts: it is already joined, so it must never restart. */}
      <Html5Audio src={audioUrl} pauseWhenBuffering />
    </AbsoluteFill>
  );
}
