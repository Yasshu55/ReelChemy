import { random } from "remotion";
import type { Shots } from "./stage.ts";

const TAIL = 8;

/** A short drafting overlay. Saved scene IDs vary between edits and survive seeks and retries. */
export function TrackingMarks({ shots, index, frame }: { shots: Shots; index: number; frame: number }) {
  const current = shots[index];
  if (!current) return null;
  const shot = current.scene ? current : shots[index - 1];
  const scene = shot?.scene;
  const kind = scene?.elements[0]?.kind;
  if (!shot || !scene || (kind !== "giant" && kind !== "phrase")) return null;
  const end = shot.endFrame + TAIL;
  if (frame >= end) return null;

  const { width, height, theme } = shots.stage;
  const sample = (key: string) => random(scene.id + key);
  const count = 3 + Math.floor(sample("count") * 3);
  const age = frame - shot.startFrame;
  const unit = Math.min(width, height) / 1080;
  const opacity = Math.min(1, (age + 1) / 5, (end - frame) / TAIL);
  const points = Array.from({ length: count }, (_, i) => {
    const phase = sample("phase" + i) * Math.PI * 2 + age / 36;
    const x = width * (0.09 + 0.81 * i / (count - 1) + 0.018 * Math.sin(phase));
    const y = height * (0.10 + 0.44 * sample("height" + i) + 0.025 * Math.cos(phase));
    return { x, y };
  });
  return (
    <svg aria-hidden width={width} height={height} style={{ position: "absolute", inset: 0, opacity }}>
      {points.map(({ x, y }, i) => {
        const previous = points[i > 1 && sample("branch" + i) < 0.4 ? i - 2 : i - 1];
        const draw = Math.min(1, Math.max(0, (age - i * 2) / 9));
        const radius = (7 + 16 * sample("radius" + i)) * unit;
        return (
          <g key={i} opacity={draw}>
            {previous && <line x1={previous.x} y1={previous.y} x2={previous.x + (x - previous.x) * draw} y2={previous.y + (y - previous.y) * draw} stroke={theme.colors.ink} strokeOpacity={0.65} strokeWidth={1.5 * unit} strokeDasharray={`${3 * unit} ${6 * unit}`} />}
            <rect rx={sample("shape" + i) < 0.25 ? radius : 0} x={x - radius} y={y - radius} width={2 * radius} height={2 * radius} fill="none" stroke={theme.colors.accent} strokeWidth={unit * 1.5} />
            <circle cx={x} cy={y} r={unit * 2.5} fill={theme.colors.ink} />
            <text x={x} y={y - radius - 4 * unit} textAnchor="middle" fill={theme.colors.ink} fontSize={13 * unit} fontFamily="monospace">{`x:${Math.round(x)} y:${Math.round(y)}`}</text>
          </g>
        );
      })}
    </svg>
  );
}
