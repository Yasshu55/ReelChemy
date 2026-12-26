"use client";

import { drawnEdit, type EdlV1, formatOf, usedAssets, type VideoFormat } from "@reelchemy/edl";
import {
  buildAudioTrack,
  getVideoMetadata,
  loadDesignFonts,
  TalkingHeadComp,
} from "@reelchemy/remotion";
import { Player, type PlayerRef } from "@remotion/player";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CutoutsView } from "@/lib/cutouts";
import { countFilms, playsFilms } from "@/lib/films";
import { formatFrame, movePlayhead } from "@/lib/playhead";
import { button } from "./styles";
import type { Assets } from "./useAssets";
import { usePlayerFrame, usePlayerState } from "./usePlayer";

/** The soundtrack is one file, and the music another. */
const AUDIO_TAGS = 2;

/** A passage of a video that is not saved, to hear how a cut would sound. */
export interface Trial {
  edl: EdlV1;
  startFrame: number;
  /** The last frame that is played. */
  endFrame: number;
  label: string;
}

interface PreviewProps {
  /** What is saved. */
  edl: EdlV1;
  trial: Trial | null;
  onTrialEnd: () => void;
  masterUrl: string;
  audioUrl: string;
  player: PlayerRef | null;
  setPlayer: (player: PlayerRef | null) => void;
  /** Called when the stored video or sound cannot be read. */
  onMediaError: () => void;
  images: Assets;
  /** Where the speaker is, for words behind them. */
  outlines: CutoutsView;
}

/** The sound from ingest. Read once, because new URLs give the same file. */
function useSourceAudio(audioUrl: string, onError: () => void) {
  const [source, setSource] = useState<Uint8Array | null>(null);
  useEffect(() => {
    if (source) return;
    const abort = new AbortController();
    const load = async () => {
      const response = await fetch(audioUrl, { signal: abort.signal });
      if (!response.ok) throw new Error("sound not available");
      setSource(new Uint8Array(await response.arrayBuffer()));
    };
    load().catch(() => {
      if (!abort.signal.aborted) onError();
    });
    return () => abort.abort();
  }, [audioUrl, source, onError]);
  return source;
}

/**
 * The edit to draw, always together with the soundtrack for its cuts. Only a
 * change of the cuts builds a new soundtrack.
 */
function usePlayable(edl: EdlV1, source: Uint8Array | null) {
  const cuts = useMemo(() => JSON.stringify(edl.keepSegments), [edl]);
  const [track, setTrack] = useState<{ cuts: string; edl: EdlV1; url: string } | null>(null);
  const latest = useRef(edl);
  latest.current = edl;

  // Before painting, so no frame ever shows new cuts with the old sound.
  useLayoutEffect(() => {
    if (!source) return;
    const { current } = latest;
    const wav = buildAudioTrack(source, current.keepSegments);
    const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
    setTrack({ cuts, edl: current, url });
  }, [cuts, source]);
  // Runs once the next track is in use, or when the editor closes.
  useEffect(() => () => {
    if (track) URL.revokeObjectURL(track.url);
  }, [track]);

  if (!track) return null;
  return { edl: track.cuts === cuts ? edl : track.edl, soundUrl: track.url };
}

/** The player waits for the fonts by itself. This tells when it must do without. */
function useFontProblem() {
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    loadDesignFonts().catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);
  return { failed, retry: load };
}

export function Preview(props: PreviewProps) {
  const { trial, onTrialEnd, masterUrl, audioUrl, player, setPlayer, onMediaError, images, outlines } = props;
  const edl = trial?.edl ?? props.edl;
  const fonts = useFontProblem();
  const source = useSourceAudio(audioUrl, onMediaError);
  const playable = usePlayable(edl, source);
  const shown = playable?.edl;
  const soundUrl = playable?.soundUrl;

  const { assets, pictures, sounds, failed } = images;
  const showsFilms = playsFilms();
  const wanted = useMemo(() => (shown ? usedAssets(drawnEdit(shown, showsFilms)).map(({ assetId }) => assetId) : []), [shown, showsFilms]);
  const missing = wanted.filter(
    (id) => failed.has(id) || !assets.some((asset) => asset.id === id && asset.status === "ready"),
  );
  // Later pictures are in memory before a scene can use them, so only the
  // first ones are worth waiting for.
  const isComplete = wanted.every((id) => pictures[id] ?? sounds[id] ?? missing.includes(id));
  const musicUrl = shown?.music && sounds[shown.music.assetId];
  const hasStarted = useRef(false);
  if (shown && isComplete) hasStarted.current = true;
  const canStart = hasStarted.current;

  const inputProps = useMemo(
    () =>
      shown && soundUrl && canStart
        ? { edl: shown, videoUrl: masterUrl, audioUrl: soundUrl, musicUrl, onVideoError: onMediaError, assets: pictures, cutouts: outlines.cutouts, showsFilms }
        : null,
    [shown, soundUrl, musicUrl, canStart, masterUrl, onMediaError, pictures, outlines.cutouts, showsFilms],
  );

  // Stay on the same picture when a cut before it changes.
  const keeps = shown?.keepSegments;
  const previousKeeps = useRef(keeps);
  useEffect(() => {
    const before = previousKeeps.current;
    previousKeeps.current = keeps;
    if (!player || !before || !keeps || before === keeps) return;
    const frame = player.getCurrentFrame();
    const target = movePlayhead(before, keeps, frame);
    if (target !== frame) player.seekTo(target);
  }, [keeps, player]);

  // After the effect above, which looks for the old picture.
  useEffect(() => {
    if (!player || !trial || shown !== trial.edl) return;
    const end = () => {
      player.pause();
      onTrialEnd();
    };
    const onFrame = ({ detail }: { detail: { frame: number } }) => {
      if (detail.frame >= trial.endFrame) end();
    };
    player.seekTo(trial.startFrame);
    player.play();
    player.addEventListener("frameupdate", onFrame);
    player.addEventListener("ended", end);
    return () => {
      player.removeEventListener("frameupdate", onFrame);
      player.removeEventListener("ended", end);
      player.pause();
    };
  }, [player, trial, shown, onTrialEnd]);

  if (!shown || !inputProps) {
    return (
      <Frame format={formatOf(edl.meta)}>
        <p role="status" className="text-sm text-muted">
          Loading preview…
        </p>
      </Frame>
    );
  }
  const metadata = getVideoMetadata(shown);
  const films = countFilms(shown);
  return (
    <div className="flex flex-col gap-3">
      <Frame format={formatOf(metadata)}>
        <Player
          ref={setPlayer}
          component={TalkingHeadComp}
          inputProps={inputProps}
          durationInFrames={metadata.durationInFrames}
          fps={metadata.fps}
          compositionWidth={metadata.width}
          compositionHeight={metadata.height}
          numberOfSharedAudioTags={AUDIO_TAGS}
          clickToPlay
          style={{ width: "100%", height: "100%" }}
        />
      </Frame>
      <Transport player={player} durationInFrames={metadata.durationInFrames} />
      {trial && (
        <p role="status" className="flex items-center gap-3 text-sm text-muted">
          {trial.label}
          <button type="button" className={button} onClick={onTrialEnd}>
            Stop
          </button>
        </p>
      )}
      {outlines.isRunning && (
        <p role="status" className="text-sm text-muted">
          Cutting out the speaker, so that the giant words can stand behind them. Until then they are in front.
        </p>
      )}
      {films > 0 && (
        <p className="text-sm text-muted">
          {films === 1 ? "One motion graphic in this video was drawn by AI." : `${films} motion graphics in this video were drawn by AI.`}
          {!showsFilms && " This browser cannot play them, so you see a simpler graphic here. The exported video has the drawn one."}
        </p>
      )}
      {fonts.failed && (
        <p role="alert" className="flex items-center gap-3 text-sm text-warn">
          The caption fonts could not be loaded, so the text here looks different from the export.
          <button type="button" className={button} onClick={fonts.retry}>
            Try again
          </button>
        </p>
      )}
      {missing.length > 0 && (
        <p role="alert" className="flex items-center gap-3 text-sm text-warn">
          <span>
            {`Missing in this video: ${missing.map((id) => assets.find((asset) => asset.id === id)?.description ?? "a removed file").join(", ")}.`}
          </span>
          <button type="button" className={button} onClick={() => void images.retry()}>
            Try again
          </button>
        </p>
      )}
    </div>
  );
}

function Frame({ format, children }: { format: VideoFormat; children: React.ReactNode }) {
  const shape = format === "horizontal" ? "aspect-16/9 w-full max-w-4xl" : "aspect-9/16 h-[min(70dvh,40rem)]";
  return (
    <div className={`mx-auto flex ${shape} items-center justify-center overflow-hidden rounded-xl bg-black`}>
      {children}
    </div>
  );
}

function Transport({
  player,
  durationInFrames,
}: {
  player: PlayerRef | null;
  durationInFrames: number;
}) {
  const last = durationInFrames - 1;
  const frame = Math.min(usePlayerFrame(player), last);
  const { playing, waiting, muted } = usePlayerState(player);
  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        className={`${button} w-16`}
        // The event is what lets the browser start the sound.
        onClick={(event) => player?.toggle(event)}
      >
        {playing ? "Pause" : "Play"}
      </button>
      <input
        type="range"
        aria-label="Position"
        aria-valuetext={formatFrame(frame)}
        min={0}
        max={last}
        value={frame}
        onChange={(event) => player?.seekTo(event.target.valueAsNumber)}
        className="min-w-0 flex-1 accent-accent"
      />
      <span className="text-sm tabular-nums text-muted">
        {formatFrame(frame)} / {formatFrame(durationInFrames)}
      </span>
      <button
        type="button"
        className={button}
        aria-pressed={muted}
        onClick={() => (muted ? player?.unmute() : player?.mute())}
      >
        Mute
      </button>
      <span role="status" className="sr-only">
        {waiting ? "Loading video" : ""}
      </span>
    </div>
  );
}
