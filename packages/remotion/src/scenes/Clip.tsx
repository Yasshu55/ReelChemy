import type { SceneElement } from "@reelchemy/edl";
import { FPS } from "@reelchemy/edl";
import { Img, OffthreadVideo, Sequence } from "remotion";
import { backing } from "../captions/Signature.tsx";
import { paint } from "../theme.ts";
import { type ElementProps, LETTERS, type SaidWords } from "./element.ts";
import type { AssetFile } from "./Picture.tsx";
import { arrive, type Box } from "./stage.ts";
import { fitWords, LINE_HEIGHT, writeLine } from "./words.ts";

/** It is still drawn for a moment while the next scene arrives. */
const TAIL_FRAMES = 12;

/** Plays from `from` on, and again from its start if the scene is longer. */
function Film({ url, durationMs, from, until }: { url: string; durationMs: number; from: number; until: number }) {
  // One frame less, because the last one can be cut short.
  const length = Math.max(1, Math.floor((durationMs * FPS) / 1_000) - 1);
  const rounds = Math.max(1, Math.ceil((until - from) / length));
  return Array.from({ length: rounds }, (_, round) => (
    <Sequence key={round} layout="none" from={from + round * length} durationInFrames={length}>
      <OffthreadVideo src={url} muted pauseWhenBuffering style={{ display: "block", width: "100%", height: "100%", objectFit: "cover" }} />
    </Sequence>
  ));
}

export interface ClipLabel {
  words: SaidWords;
  color: string;
  uppercase: boolean;
  /** The part of the picture that the caption takes, from the top. Null if it is not on the clip. */
  caption: { top: number; bottom: number } | null;
}
const LABEL_SIZE = 116;

/** In the middle of the clip, or as far from the caption as there is room. */
export function labelMiddle(box: Box, height: number, caption: ClipLabel["caption"]): number {
  const center = box.y + box.height / 2;
  const isClear = (at: number) => !caption || at + height / 2 <= caption.top || at - height / 2 >= caption.bottom;
  const [high, low] = [box.y + height * 0.8, box.y + box.height - height * 0.8];
  return [center, low, high].find((at) => isClear(at) && at >= box.y && at <= box.y + box.height) ?? center;
}

function Label({ words, color, uppercase, caption, box, frame, startFrame, endFrame, theme }: ClipLabel & Pick<ElementProps, "box" | "frame" | "startFrame" | "endFrame" | "theme">) {
  const line = writeLine(words);
  const texts = (uppercase ? line.toUpperCase() : line).split(" ");
  const { size, lines } = fitWords(texts, { size: LABEL_SIZE, width: box.width * 0.88, height: Math.max(box.height * 0.6, 60), lines: 2 });
  const height = lines.length * size * LINE_HEIGHT;
  return (
    <div dir="auto" style={{ ...LETTERS, position: "absolute", left: 0, width: box.width, top: labelMiddle(box, height, caption) - box.y - height / 2, textAlign: "center", fontSize: size, lineHeight: LINE_HEIGHT, color, textShadow: backing(color, "footage") }}>
      {lines.map((indexes) => (
        <div key={indexes[0]}>
          {indexes.map((index, position) => {
            const shown = arrive(frame, Math.max(startFrame, words[index]?.startFrame ?? startFrame), 6, endFrame);
            return (
              <span key={index}>
                {position > 0 && " "}
                <span style={{ display: "inline-block", opacity: shown, transform: `translateY(${(1 - shown) * 0.2 * theme.motion.rise}em)`, ...paint(color, theme, true) }}>{texts[index]}</span>
              </span>
            );
          })}
        </div>
      ))}
    </div>
  );
}

const TAPE = "rgba(244, 224, 160, 0.86)";

/** Footage or a photo, taped to the paper or filling its whole area. */
export function Clip({ element, file, box, frame, startFrame, endFrame, isReturning, theme, radius = 0, label }: ElementProps & {
  element: Extract<SceneElement, { kind: "clip" }>;
  file: AssetFile | undefined;
  /** Of its corners, where it fills a card. */
  radius?: number;
  /** Words on it, away from the caption. */
  label?: ClipLabel | undefined;
}) {
  if (!file) return null;
  const shown = isReturning ? 1 : arrive(frame, startFrame, 8, endFrame);
  // Closer over the whole scene, so that a still picture lives too.
  const zoom = 1 + 0.07 * Math.min(1, Math.max(0, (frame - startFrame) / Math.max(1, endFrame - startFrame)));
  const inner =
    file.durationMs === undefined ? (
      <Img src={file.url} style={{ display: "block", width: "100%", height: "100%", objectFit: "cover", transform: `scale(${zoom})` }} />
    ) : (
      <Film url={file.url} durationMs={file.durationMs} from={startFrame} until={endFrame + TAIL_FRAMES} />
    );
  if (element.treatment === "full") {
    // Before its word the paper shows. Then it wipes in from the side.
    return (
      <div style={{ position: "absolute", left: box.x, top: box.y, width: box.width, height: box.height, overflow: "hidden", borderRadius: radius, clipPath: shown < 1 ? `inset(0 ${(1 - shown) * 100}% 0 0)` : "none" }}>
        {inner}
        {label && label.words.length > 0 && <Label {...label} box={box} frame={frame} startFrame={startFrame} endFrame={endFrame} theme={theme} />}
      </div>
    );
  }
  const edge = 16;
  const aspect = Math.min(1.7, Math.max(0.8, file.width / file.height));
  const width = Math.min(box.width * 0.92, box.height * 0.9 * aspect);
  const height = width / aspect;
  return (
    <div
      style={{
        position: "absolute",
        left: box.x + (box.width - width) / 2,
        top: box.y + (box.height - height) / 2,
        width,
        height,
        boxSizing: "border-box",
        border: `${edge}px solid #FFFFFF`,
        borderRadius: 8,
        backgroundColor: "#FFFFFF",
        boxShadow: "0 18px 44px rgba(40, 32, 18, 0.26)",
        opacity: Math.min(1, shown * 2),
        transform: `translateY(${(1 - shown) * 70 * theme.motion.rise}px) rotate(${-2.2 * theme.motion.tilt * shown}deg)`,
      }}
    >
      <div style={{ width: "100%", height: "100%", overflow: "hidden", borderRadius: 3 }}>{inner}</div>
      {/* Tape holds what lies crooked. */}
      {theme.motion.tilt > 0 && <div style={{ position: "absolute", left: width * 0.36, top: -edge - 30, width: width * 0.24, height: 48, backgroundColor: TAPE, transform: "rotate(2deg)" }} />}
    </div>
  );
}
