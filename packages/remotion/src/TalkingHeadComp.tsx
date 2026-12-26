import { buildSchedule, drawnEdit, type EdlV1 } from "@reelchemy/edl";
import { AbsoluteFill, Html5Audio, OffthreadVideo, Sequence } from "remotion";
import { CaptionLayer } from "./captions/CaptionLayer.tsx";
import { usesDesignFonts } from "./fonts.ts";
import { LoadFonts } from "./LoadFonts.tsx";
import { Music } from "./Music.tsx";
import { Credits } from "./overlays/Credits.tsx";
import { Titles } from "./overlays/Titles.tsx";
import type { AssetFiles } from "./scenes/Picture.tsx";
import type { Reel } from "./scenes/film.ts";
import { type Cutouts, getDepth } from "./scenes/depth.ts";
import { DepthLayer } from "./scenes/DepthLayer.tsx";
import { FootagePage } from "./scenes/FootagePage.tsx";
import { SceneLayer } from "./scenes/SceneLayer.tsx";
import { SpeakerLayer } from "./scenes/SpeakerLayer.tsx";
import { getShots } from "./scenes/stage.ts";

/** A type, not an interface: Remotion needs props assignable to a record. */
export type TalkingHeadProps = {
  edl: EdlV1;
  /** The silent master.mp4. */
  videoUrl: string;
  /** The WAV from buildAudioTrack for this same edl, not the source audio. */
  audioUrl: string;
  /** The file of `edl.music`. The editor says so if it is missing, and an export refuses. */
  musicUrl?: string | undefined;
  /** Player only. Without it, Remotion logs the signed URL on an error. */
  onVideoError?: () => void;
  /** The project's pictures that the scenes use, by asset ID. */
  assets?: AssetFiles;
  /** Where the people are, for giant words behind them. Without it the words are in front. */
  cutouts?: Cutouts;
  /** False in a browser that cannot play transparent films. It draws what stands in for them. */
  showsFilms?: boolean;
};

/** How long before a cut its next part starts loading in the Player. */
const PREMOUNT_FRAMES = 30;

/**
 * Aims slightly inside each source frame instead of at its exact start. Chrome
 * drops everything below a microsecond when it seeks, so an exact start can
 * land in the frame before it, and after a cut that is a removed frame.
 */
const INSIDE_FRAME = 0.01;

/**
 * How far picture or sound may drift from the playhead before the Player
 * corrects it. Remotion's own limit, 0.45 s, lets lips and voice come apart.
 * Below 0.15 s the corrections themselves can make playback stall.
 */
const MAX_DRIFT_SECONDS = 0.15;

/** Size and length for both the Player and the export. */
export function getVideoMetadata({ keepSegments, meta }: EdlV1) {
  return {
    durationInFrames: buildSchedule(keepSegments).durationInFrames,
    fps: meta.fps,
    width: meta.width,
    height: meta.height,
  };
}

const shown = { true: new WeakMap<EdlV1, EdlV1>(), false: new WeakMap<EdlV1, EdlV1>() };
/** The same object for every frame, because others remember what they worked out from it. */
function shownEdit(edl: EdlV1, showsFilms: boolean): EdlV1 {
  const known = shown[`${showsFilms}`];
  const drawn = known.get(edl) ?? drawnEdit(edl, showsFilms);
  known.set(edl, drawn);
  return drawn;
}

/** The one video that both the Player and the export draw (SPEC.md §7.4). */
export function TalkingHeadComp({
  edl: given,
  videoUrl,
  audioUrl,
  musicUrl,
  onVideoError,
  assets,
  cutouts,
  showsFilms = true,
}: TalkingHeadProps) {
  const edl = shownEdit(given, showsFilms);
  const shots = getShots(edl);
  const depth = getDepth(edl, shots, cutouts);
  const play = (reels: readonly Reel[], src = videoUrl) =>
    reels.map(({ sourceStartFrame, outputStartFrame, length }) => (
      <Sequence
        // The source position, so an edit elsewhere keeps this one loaded.
        key={sourceStartFrame}
        from={outputStartFrame}
        durationInFrames={length}
        premountFor={PREMOUNT_FRAMES}
      >
        <OffthreadVideo
          src={src}
          muted
          trimBefore={sourceStartFrame + INSIDE_FRAME}
          durationInFrames={length}
          pauseWhenBuffering
          acceptableTimeShiftInSeconds={MAX_DRIFT_SECONDS}
          {...(onVideoError ? { onError: onVideoError } : {})}
          // Older edits do not know the shape of the video. Theirs fills the
          // format and loses its sides. The others are cropped by their view.
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      </Sequence>
    ));
  return (
    <AbsoluteFill style={{ backgroundColor: "black" }}>
      {usesDesignFonts(edl) && <LoadFonts />}
      {shots.stage.theme.background.pattern === "footage" && <FootagePage edl={edl} shots={shots} play={play} />}
      <SceneLayer on="paper" shots={shots} edl={edl} assets={assets} />
      <SpeakerLayer edl={edl} shots={shots} play={play}>
        {play(buildSchedule(edl.keepSegments).ranges.map(({ sourceStartFrame, sourceEndFrame, outputStartFrame }) => ({
          sourceStartFrame, outputStartFrame, length: sourceEndFrame - sourceStartFrame,
        })))}
      </SpeakerLayer>
      <DepthLayer edl={edl} shots={shots} depth={depth} play={play} />
      <SceneLayer on="footage" shots={shots} edl={edl} assets={assets} behind={depth.behind} />
      <CaptionLayer edl={edl} shots={shots} />
      <Titles edl={edl} />
      <Credits edl={edl} assets={assets} />
      {/* Outside the cuts: it is already joined, so it must never restart. */}
      <Html5Audio
        src={audioUrl}
        pauseWhenBuffering
        acceptableTimeShiftInSeconds={MAX_DRIFT_SECONDS}
      />
      {edl.music && musicUrl && <Music edl={edl} url={musicUrl} />}
    </AbsoluteFill>
  );
}
