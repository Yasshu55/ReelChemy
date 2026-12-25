import type { CSSProperties, ReactNode } from "react";
import { Stroke } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import { arrive } from "./stage.ts";

/** How far each sheet has slipped, from the top one down. */
const SHEETS = [
  { x: 0, y: 0, turn: 8 },
  { x: -10, y: 9, turn: 3.5 },
  { x: -20, y: 17, turn: -0.5 },
  { x: -32, y: 25, turn: -4.5 },
  { x: -43, y: 32, turn: -8.5 },
  { x: -56, y: 40, turn: -13 },
  { x: -68, y: 46, turn: -17.5 },
];
const WIDTH = 700;
const HEIGHT = 500;
const SHEET_AREA = 325 * 420;
/** Nothing here can be read, so nothing is claimed about anyone's papers. */
const TEXT = [
  [86, 112], [105, 154], [124, 84], [194, 240], [218, 240], [242, 240], [266, 240], [290, 240], [342, 126], [361, 100],
] as const;
const block = (color: string, left: number, top: number, width: number, height: number, opacity = 1): CSSProperties => ({
  position: "absolute", left, top, width, height, opacity, borderRadius: height / 3, backgroundColor: color,
});

function BlankPage({ ink }: { ink: string }) {
  return (
    <>
      <div style={block(ink, 36, 40, 126, 24)} />
      {TEXT.map(([top, width]) => (
        <div key={top} style={block(ink, 36, top, width, 7, 0.26)} />
      ))}
      <div style={block(ink, 222, 344, 64, 17, 0.6)} />
    </>
  );
}

/**
 * Sheets of paper that fan out from the top one, then get a ring drawn round
 * them. A `picture` fills the top sheet, which takes its shape.
 */
export function PaperStack({
  box,
  frame,
  startFrame,
  endFrame,
  isReturning,
  accent,
  theme,
  picture,
  aspect = 270 / 350,
}: ElementProps & { picture?: ReactNode; aspect?: number }) {
  const landed = arrive(frame, startFrame, 8, endFrame);
  const since = (delay: number, frames: number) =>
    isReturning ? 1 : arrive(frame, startFrame + delay, frames, endFrame);
  const scale = Math.min(box.height / HEIGHT, box.width / WIDTH);
  const width = Math.min(480, Math.max(260, Math.sqrt(SHEET_AREA * aspect)));
  const height = width / aspect;
  const fit = Math.min(1, 425 / height);
  return (
    <div
      aria-hidden
      style={{
        position: "absolute",
        left: box.x + (box.width - WIDTH * scale) / 2,
        top: box.y + (box.height - HEIGHT * scale) / 2,
        width: WIDTH,
        height: HEIGHT,
        opacity: landed,
        transformOrigin: "0 0",
        transform: `translateY(${(landed - 1) * 60 * theme.motion.rise}px) scale(${scale})`,
      }}
    >
      {SHEETS.map((sheet, index) => {
        const moved = index === 0 ? 1 : since(3 + index, 10);
        const isTop = index === 0;
        return (
          <div
            key={sheet.turn}
            style={{
              position: "absolute",
              left: 390 - width / 2,
              top: 245 - height / 2,
              width,
              height,
              boxSizing: "border-box",
              overflow: "visible",
              border: "1.5px solid #D9CBB2",
              borderRadius: 6,
              backgroundColor: isTop ? theme.colors.sheet : index % 2 ? "#F4EADA" : "#EFE3CF",
              boxShadow: isTop ? "4px 9px 22px rgba(74, 52, 16, 0.22)" : "3px 6px 12px rgba(74, 52, 16, 0.12)",
              transform: `translate(${sheet.x * moved}px, ${sheet.y * moved}px) rotate(${8 + (sheet.turn - 8) * moved}deg) scale(${fit})`,
            }}
          >
            {isTop && (
              <>
                {picture ?? <BlankPage ink={theme.colors.ink} />}
                {/* The clip. */}
                <svg width={40} height={80} style={{ position: "absolute", right: 26, top: -24, overflow: "visible" }}>
                  <path d="M8 8 v50 a12 12 0 0 0 24 0 v-42 a8.5 8.5 0 0 0 -17 0 v36" fill="none" stroke={accent} strokeWidth={5.5} strokeLinecap="round" />
                </svg>
              </>
            )}
          </div>
        );
      }).reverse()}
      <svg width={WIDTH} height={HEIGHT} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
        {theme.graphics.marks === "drawn" && <Stroke
          path="M604 84 C 726 112, 700 246, 474 350 C 290 434, 44 484, 30 408 C 20 350, 100 302, 184 272"
          drawn={since(16, 10)}
          color={accent}
          width={8}
        />}
      </svg>
    </div>
  );
}
