import { assetIdsOf, builtIn, type Scene, type SceneElement } from "@reelchemy/edl";
import { type Box, divide, linePath, placeIcons, placeSides, placeStack, planSteps, speakerSurface, type Stage } from "@reelchemy/remotion";

/** Lengths of the bars. They stand for no figure. */
const BARS = [1, 0.62, 0.38, 0.24];

function Part({ element: given, stage, layout, box, picture, isOnPaper }: {
  element: SceneElement;
  stage: Stage;
  layout: Scene["layout"];
  box: Box;
  picture: string | undefined;
  isOnPaper: boolean;
}) {
  const element = builtIn(given);
  const { x, y, width, height } = box;
  const { accent: ACCENT, bar: BAR, ink: INK, sheet: SHEET } = stage.layouts[layout].theme.colors;
  if (element.kind === "comparison") {
    const rows = element.factIds.length + (element.result ? 1 : 0);
    const row = height / rows;
    return (
      <>
        {element.factIds.map((id, index) => (
          <rect key={id} x={x} y={y + index * row + row * 0.35} width={width * BARS[index]!} height={row * 0.35} rx={14} fill={index === element.factIds.length - 1 ? ACCENT : BAR} />
        ))}
        {element.result && <rect x={x} y={y + (rows - 1) * row + row * 0.3} width={width * 0.5} height={row * 0.5} rx={24} fill={INK} />}
      </>
    );
  }
  if (element.kind === "list") {
    const row = height / element.rows.length;
    return element.rows.map((_, index) => (
      <g key={index}>
        <rect x={x} y={y + index * row + row * 0.1} width={width} height={row * 0.8} rx={24} fill={SHEET} stroke={INK} strokeWidth={6} />
        <circle cx={x + row * 0.5} cy={y + (index + 0.5) * row} r={row * 0.2} fill={ACCENT} />
      </g>
    ));
  }
  if (element.kind === "chat") {
    const row = height / element.rows.length;
    return element.rows.map(({ side }, index) => (
      <rect key={index} x={side === "right" ? x + width * 0.35 : x} y={y + index * row + row * 0.15} width={width * 0.65} height={row * 0.7} rx={40} fill={side === "right" ? ACCENT : SHEET} stroke={INK} strokeWidth={side === "right" ? 0 : 6} />
    ));
  }
  if (element.kind === "curve") {
    return (
      <g transform={`translate(${x + 20} ${y + height * 0.15})`}>
        <path d={linePath(element.shape, width - 40, height * 0.7)} fill="none" stroke={ACCENT} strokeWidth={24} strokeLinecap="round" />
        <path d={`M0 ${height * 0.72} H${width - 40}`} stroke={INK} strokeWidth={8} />
      </g>
    );
  }
  if (element.kind === "steps" || element.kind === "contrast") {
    const places = element.kind === "steps" ? planSteps(element.form, element.rows.length, box).boxes : placeSides(box);
    return places.map((place, index) => <rect key={index} {...place} rx={26} fill={SHEET} stroke={index === places.length - 1 ? ACCENT : INK} strokeWidth={10} />);
  }
  if (element.kind === "icons") {
    return placeIcons(element.rows.length, box).map((place, index) => (
      <circle key={index} cx={place.x + place.width / 2} cy={place.y + place.height * 0.4} r={Math.min(place.width, place.height) * 0.3} fill={ACCENT} />
    ));
  }
  if (element.kind === "figure") {
    return <rect x={x + width * 0.15} y={y + height * 0.3} width={width * 0.7} height={height * 0.35} rx={30} fill={ACCENT} />;
  }
  if (element.kind === "card") {
    const area = stage.cardArea(72);
    return <rect x={area.x} y={area.y} width={area.width * 0.7} height={area.height * 0.75} rx={30} fill={element.role === "action" ? ACCENT : "#FFFFFF"} />;
  }
  if (element.kind === "clip" && element.treatment === "full") {
    return picture ? (
      <image href={picture} x={x} y={y} width={width} height={height} preserveAspectRatio="xMidYMid slice" />
    ) : (
      <rect x={x} y={y} width={width} height={height} fill="#7C8B99" />
    );
  }
  if (element.kind === "chapter") {
    return (
      <>
        <rect x={x + width * 0.36} y={y + height * 0.3} width={width * 0.28} height={height * 0.06} rx={20} fill={BAR} />
        <rect x={x + width * 0.12} y={y + height * 0.42} width={width * 0.76} height={height * 0.17} rx={30} fill={INK} />
      </>
    );
  }
  if (element.kind === "giant") {
    return <rect x={stage.width * 0.08} y={stage.height * 0.06} width={stage.width * 0.84} height={stage.height * 0.12} rx={20} fill={stage.theme.giant.color === "accent" ? ACCENT : "#FFFFFF"} />;
  }
  if (element.kind === "takeaway" || element.kind === "phrase") {
    return <rect x={x + width * 0.12} y={y + height * 0.25} width={width * 0.76} height={Math.min(height * 0.5, 130)} rx={40} fill={isOnPaper ? INK : "#FFFFFF"} />;
  }
  if (element.kind === "evidence" || element.kind === "clip" || (element.kind === "asset" && element.treatment === "card")) {
    return picture ? (
      <image href={picture} x={x} y={y} width={width} height={height} />
    ) : (
      <rect x={x + width * 0.15} y={y} width={width * 0.7} height={height} rx={20} fill={SHEET} stroke={INK} strokeWidth={8} />
    );
  }
  // A pile, with the picture on top if there is one.
  const [w, h] = [Math.min(width * 0.6, height * 0.62), Math.min(height * 0.78, width * 0.75)];
  const at = { x: x + (width - w) / 2, y: y + (height - h) / 2 };
  return (
    <>
      {[-14, -5, 5].map((turn) => (
        <rect key={turn} {...at} width={w} height={h} rx={10} fill={SHEET} stroke={INK} strokeWidth={6} transform={`rotate(${turn} ${x + width / 2} ${y + height / 2})`} />
      ))}
      {picture && <image href={picture} {...at} width={w} height={h} transform={`rotate(5 ${x + width / 2} ${y + height / 2})`} />}
    </>
  );
}

const stillOf = (picture: { url: string; durationMs?: number } | undefined) =>
  picture?.durationMs === undefined ? picture?.url : undefined;

/**
 * How a scene divides the picture: the real layout with stand-in shapes. The
 * real graphic is made only after the user said yes (SPEC.md §6.7).
 */
export function Sample({ scene, stage, pictures }: {
  scene: Omit<Scene, "id">;
  stage: Stage;
  /** Those in memory. A clip has a length, and gets a stand-in shape. */
  pictures: Record<string, { url: string; durationMs?: number }>;
}) {
  const { width: WIDTH, height: HEIGHT, format } = stage;
  const { speaker, graphic, panel, caption, isHidden, theme } = stage.layouts[scene.layout];
  const { paper: PAPER, grid: GRID, ink: INK } = stage.theme.colors;
  const SHEET = theme.colors.sheet;
  const isOnPaper = scene.layout !== "speaker" || speakerSurface(stage) === "paper";
  const boxes = divide(graphic, scene.elements);
  const stack = scene.layout === "cover" ? placeStack(scene.elements.map(() => 1), stage) : null;
  const { x, y, width, height, radius } = speaker;
  const middle = x + width / 2;
  const head = width * 0.17;
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Example of the layout" className={`${format === "horizontal" ? "w-32" : "w-20"} shrink-0 self-start rounded-lg`}>
      <rect width={WIDTH} height={HEIGHT} fill={PAPER} />
      <path d={[1, 2, 3].map((n) => `M0 ${(HEIGHT * n) / 4}H${WIDTH}M${(WIDTH * n) / 4} 0V${HEIGHT}`).join("")} stroke={GRID} strokeWidth={8} />
      {panel && <rect x={panel.x} y={panel.y} width={panel.width} height={panel.height} rx={panel.radius} fill={SHEET} stroke={GRID} strokeWidth={8} />}
      {!isHidden && <svg x={x} y={y} width={width} height={height} viewBox={`${x} ${y} ${width} ${height}`}>
        <rect x={x} y={y} width={width} height={height} rx={radius} fill="#404040" />
        <circle cx={middle} cy={y + height * 0.38} r={head} fill="#A3A3A3" />
        <ellipse cx={middle} cy={y + height * 0.38 + head * 3.3} rx={head * 2.1} ry={head * 2} fill="#A3A3A3" />
      </svg>}
      {scene.elements.map((element, index) => (
        <Part
          key={index}
          element={element}
          stage={stage}
          layout={scene.layout}
          box={stack ? stack[index]! : element.kind === "clip" && element.treatment === "full" && scene.layout === "band" ? stage.bandArea : boxes[index]!}
          picture={stillOf(pictures[assetIdsOf(element).at(-1) ?? ""])}
          isOnPaper={isOnPaper}
        />
      ))}
      <rect x={WIDTH * 0.25} y={((caption?.center ?? (format === "horizontal" ? 85 : 72)) / 100) * HEIGHT - 28} width={WIDTH * 0.5} height={56} rx={28} fill={isOnPaper ? INK : "#FFFFFF"} />
    </svg>
  );
}
