import type { EdlV1 } from "@reelchemy/edl";
import { type ReactNode, useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { DESIGN_FONT, NARROW_FONT } from "../fonts.ts";
import { SANS_SPACING } from "../measure.ts";
import { type Depth, isGiantUpper, LETTERS, writeGiant } from "./depth.ts";
import { planFilm, type Reel, type Take } from "./film.ts";
import { Picture } from "./SpeakerLayer.tsx";
import { arrive, movingInto, passageAt, shotIndexAt, type Shots } from "./stage.ts";

const DIM_FRAMES = 9;
const LEAVE_FRAMES = 5;
const FILL = { position: "absolute", inset: 0 } as const;

/**
 * Puts giant words between the people and what is behind them. The video of
 * the outline is white where people are, and two blends make of it exactly
 *
 *   picture × (1 − word × behind) + color × word × behind
 *
 * so it needs no video with transparent parts, which not every browser plays.
 */
export function DepthLayer({
  edl,
  shots,
  depth,
  play,
}: {
  edl: EdlV1;
  shots: Shots;
  depth: { scenes: readonly Depth[] };
  play: (reels: readonly Reel[], src: string) => ReactNode;
}) {
  const film = useMemo(() => planFilm(edl, shots), [edl, shots]);
  const frame = useCurrentFrame();
  const { theme } = shots.stage;
  const index = shotIndexAt(shots, frame);
  const current = shots[index];
  // With a fade, a slide or a zoom into the next scene, the words go with the picture.
  const passage = movingInto(shots, frame).index === index ? null : passageAt(shots, frame);
  const left = passage ? (passage.isLeaving ? passage.seen : 0) : 1;
  const isGiant = current?.scene?.elements[0]?.kind === "giant";
  // Always there, so that the videos can load before their scene.
  return (
    <>
      {depth.scenes.map(({ shot, url, reels, ...giant }) => {
        const isNow = shot.startFrame <= frame && frame < shot.endFrame;
        const stays = Math.min(left, (shot.endFrame - frame) / LEAVE_FRAMES);
        const dark = isNow ? theme.giant.dim * Math.min(arrive(frame, shot.startFrame, DIM_FRAMES), stays) : 0;
        const level = Math.round(255 * (1 - dark));
        const color = theme.giant.color === "accent" ? theme.colors.accent : edl.captionStyle.textColor;
        const outline = (take: Take | undefined) => <Picture take={take}>{play(reels, url)}</Picture>;
        const take = isNow ? film.takesAt(frame).takes[0] : undefined;
        const line = { ...giant, frame, startFrame: shot.startFrame, endFrame: shot.endFrame, opacity: stays, isUpper: isGiantUpper(theme) };
        return (
          <div key={shot.scene!.id} style={isNow ? {} : { visibility: "hidden" }}>
            <div style={{ ...FILL, isolation: "isolate", mixBlendMode: "multiply", backgroundColor: `rgb(${level}, ${level}, ${level})` }}>
              <Line {...line} color="#000000" />
              <div style={{ ...FILL, mixBlendMode: "screen" }}>{outline(take)}</div>
            </div>
            <div style={{ ...FILL, isolation: "isolate", mixBlendMode: "plus-lighter", backgroundColor: "#000000" }}>
              <Line {...line} color={color} />
              <div style={{ ...FILL, mixBlendMode: "multiply", filter: "invert(1)" }}>{outline(take)}</div>
            </div>
            {isNow && theme.giant.outline && <Line {...line} color={color} isOutline />}
          </div>
        );
      })}
      {isGiant && theme.giant.frame && <ThinFrame shots={shots} frame={frame} startFrame={current.startFrame} endFrame={current.endFrame} />}
    </>
  );
}

function Line({ words, place, heads, frame, startFrame, endFrame, opacity, color, isUpper, isOutline = false }: Pick<Depth, "words" | "place" | "heads"> & {
  frame: number;
  startFrame: number;
  endFrame: number;
  opacity: number;
  color: string;
  isUpper: boolean;
  /** Only the edge of the letters, and never on a face. */
  isOutline?: boolean;
}) {
  const { size, baseline, isNarrow } = place;
  const texts = writeGiant(words).split(" ");
  // It comes a little closer all the time, slower than the person does.
  const drift = 1 + 0.035 * Math.min(1, Math.max(0, (frame - startFrame) / Math.max(1, endFrame - startFrame)));
  const [left, top] = [Math.min(...heads.map(({ x }) => x)), Math.min(...heads.map(({ y }) => y))];
  const [right, bottom] = [Math.max(...heads.map(({ x, width }) => x + width)), Math.max(...heads.map(({ y, height }) => y + height))];
  const mask = `radial-gradient(ellipse ${(right - left) * 0.62}px ${(bottom - top) * 0.62}px at ${(left + right) / 2}px ${(top + bottom) / 2}px, transparent 92%, black 100%)`;
  return (
    <div style={{ ...FILL, opacity, ...(isOutline ? { maskImage: mask, WebkitMaskImage: mask } : {}) }}>
      <div
        dir="auto"
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: baseline - LETTERS[isNarrow ? "narrow" : "sans"].baseline * size,
          textAlign: "center",
          whiteSpace: "nowrap",
          fontFamily: isNarrow ? NARROW_FONT : DESIGN_FONT,
          fontWeight: isNarrow ? 400 : 800,
          letterSpacing: isNarrow ? 0 : `${SANS_SPACING}em`,
          textTransform: isNarrow || isUpper ? "uppercase" : "none",
          fontSize: size,
          lineHeight: 1,
          color: isOutline ? "transparent" : color,
          ...(isOutline ? { WebkitTextStroke: `3px ${color}` } : {}),
          transform: `scale(${drift})`,
        }}
      >
        {texts.map((text, index) => {
          const shown = arrive(frame, words[index]?.startFrame ?? startFrame, 7, endFrame);
          return (
            <span key={index}>
              {index > 0 && " "}
              {/* It rises from behind the shoulders. */}
              <span style={{ display: "inline-block", opacity: shown, transform: `translateY(${(1 - shown) * 0.3}em)` }}>{text}</span>
            </span>
          );
        })}
      </div>
    </div>
  );
}

/** A thin line around the picture, drawn as the scene begins, and a dotted one across. */
function ThinFrame({ shots, frame, startFrame, endFrame }: { shots: Shots; frame: number; startFrame: number; endFrame: number }) {
  const { width, height, theme } = shots.stage;
  const drawn = arrive(frame, startFrame, 14, endFrame);
  const edge = Math.min(width, height) * 0.035;
  const opacity = Math.min(1, (endFrame - frame) / LEAVE_FRAMES) * 0.85;
  const length = 2 * (width + height - 4 * edge);
  const along = (frame - startFrame) / Math.max(1, endFrame - startFrame);
  const y = height * (0.62 + 0.05 * along);
  return (
    <svg aria-hidden width={width} height={height} style={{ ...FILL, opacity }}>
      <rect x={edge} y={edge} width={width - 2 * edge} height={height - 2 * edge} fill="none" stroke={theme.colors.accent} strokeWidth={2.5} strokeDasharray={length} strokeDashoffset={length * (1 - drawn)} />
      <path d={`M${edge} ${y} H${edge + (width - 2 * edge) * 0.14 * drawn} M${width - edge} ${y} H${width - edge - (width - 2 * edge) * 0.14 * drawn}`} stroke={theme.colors.accent} strokeWidth={4} strokeDasharray="4 12" fill="none" />
    </svg>
  );
}
