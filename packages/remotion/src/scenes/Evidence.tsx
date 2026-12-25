import type { SceneElement } from "@reelchemy/edl";
import { Img } from "remotion";
import { Stroke } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import type { AssetFile, AssetFiles } from "./Picture.tsx";
import { arrive, type Box } from "./stage.ts";

type Element = Extract<SceneElement, { kind: "evidence" }>;
type Region = NonNullable<Element["pictures"][number]["mark"]>["region"];

const MOVE_FRAMES = 12;
const GAP = 34;
/** A marked part must be this large to be read on a phone. */
const READABLE = { width: 300, height: 84 };

/** A picture inside its card: the card, and the size and place of the picture in it. */
interface View {
  card: Box;
  scale: number;
  x: number;
  y: number;
}
const mix = (a: number, b: number, share: number) => a + (b - a) * share;
const mixBox = (a: Box, b: Box, share: number): Box => ({
  x: mix(a.x, b.x, share),
  y: mix(a.y, b.y, share),
  width: mix(a.width, b.width, share),
  height: mix(a.height, b.height, share),
});

/** The whole picture, as large as its place allows. */
function wholeView(place: Box, file: AssetFile): View {
  const scale = Math.min(place.width / file.width, place.height / file.height);
  const [width, height] = [file.width * scale, file.height * scale];
  return { card: { x: place.x + (place.width - width) / 2, y: place.y + (place.height - height) / 2, width, height }, scale, x: 0, y: 0 };
}

/** Closer to the marked part, never beyond the edges of the picture. */
function closeView(place: Box, file: AssetFile, region: Region): View {
  const [width, height] = [(region.width / 100) * file.width, (region.height / 100) * file.height];
  // The card may take the shape of its place, but no more of it than the picture can fill.
  const wanted = Math.min((place.width * 0.4) / width, (place.height * 0.26) / height, 5);
  const scale = Math.max(wanted, wholeView(place, file).scale);
  const card = { width: Math.min(place.width, file.width * scale), height: Math.min(place.height, file.height * scale) };
  const along = (size: number, picture: number, middle: number) => Math.min(0, Math.max(size - picture * scale, size / 2 - middle * scale));
  return {
    card: { ...card, x: place.x + (place.width - card.width) / 2, y: place.y + (place.height - card.height) / 2 },
    scale,
    x: along(card.width, file.width, (region.x / 100) * file.width + width / 2),
    y: along(card.height, file.height, (region.y / 100) * file.height + height / 2),
  };
}

const isReadable = ({ scale }: View, file: AssetFile, { width, height }: Region) =>
  (width / 100) * file.width * scale >= READABLE.width || (height / 100) * file.height * scale >= READABLE.height;

/** Where picture `index` lies while picture `newest` is the large one. */
export function placeOf(index: number, newest: number, box: Box, isWide: boolean): Box {
  if (newest === 0) return box;
  if (isWide) {
    const small = box.height * 0.3;
    if (index === newest) return { ...box, y: box.y + small + GAP, height: box.height - small - GAP };
    const width = (box.width - GAP * (newest - 1)) / newest;
    return { x: box.x + index * (width + GAP), y: box.y, width, height: small };
  }
  const small = box.width * 0.33;
  if (index === newest) return { ...box, x: box.x + small + GAP, width: box.width - small - GAP };
  const height = (box.height - GAP * (newest - 1)) / newest;
  return { x: box.x, y: box.y + index * (height + GAP), width: small, height };
}

/**
 * Pictures that prove what is said. The newest is large and sharp. The earlier
 * ones step aside. A part is marked on the word that names it, and the picture
 * comes closer if that part would be too small to read.
 */
export function Evidence({ element, files, partFrames, box, frame, endFrame, isReturning, accent, theme }: ElementProps & {
  element: Element;
  files: AssetFiles | undefined;
  /** The pictures in order, then the mark of each. */
  partFrames: readonly number[];
}) {
  const isDrawn = theme.graphics.marks === "drawn";
  const count = element.pictures.length;
  const area = { x: box.x + 10, y: box.y + 10, width: box.width - 20, height: box.height - 20 };
  const loaded = element.pictures.map(({ assetId }) => files?.[assetId]);
  const newest = isReturning ? count - 1 : partFrames.slice(0, count).findLastIndex((from) => from <= frame);
  if (newest < 0) return null;
  const isWideAt = (index: number) => {
    const file = loaded[index];
    return file !== undefined && file.width / file.height > 1.15;
  };
  const arrival = isReturning ? 1 : arrive(frame, partFrames[newest]!, MOVE_FRAMES, endFrame);

  const viewAt = (index: number, large: number, file: AssetFile, close: number): View => {
    const place = placeOf(index, large, area, isWideAt(large));
    const whole = wholeView(place, file);
    const region = element.pictures[index]?.mark?.region;
    if (!region || close === 0 || isReadable(whole, file, region)) return whole;
    const near = closeView(place, file, region);
    return { card: mixBox(whole.card, near.card, close), scale: mix(whole.scale, near.scale, close), x: mix(whole.x, near.x, close), y: mix(whole.y, near.y, close) };
  };

  const cards = element.pictures.slice(0, newest + 1).map(({ assetId, mark }, index) => {
    const file = loaded[index];
    if (!file) return null;
    const markedFrom = Math.max(partFrames[count + index] ?? 0, partFrames[index]!);
    const marked = mark ? (isReturning ? 1 : arrive(frame, markedFrom, 10, endFrame)) : 0;
    const drawn = mark ? (isReturning ? 1 : arrive(frame, markedFrom + 5, 12, endFrame)) : 0;
    const now = viewAt(index, newest, file, marked);
    const isNewest = index === newest;
    const before = isNewest || newest === 0 ? now : viewAt(index, newest - 1, file, marked);
    const card = mixBox(before.card, now.card, arrival);
    const [scale, x, y] = [mix(before.scale, now.scale, arrival), mix(before.x, now.x, arrival), mix(before.y, now.y, arrival)];
    const dim = isNewest ? 0 : index === newest - 1 ? arrival : 1;
    return { assetId, file, mark, drawn, card, scale, x, y, dim, isNewest, opacity: isNewest ? Math.min(1, arrival * 1.6) : 1 };
  });
  const [from, to] = [cards[newest - 1]?.card, cards[newest]?.card];
  return (
    <>
      {cards.map((view) => {
        if (!view) return null;
        const { assetId, file, mark, drawn, card, scale, x, y, dim, isNewest, opacity } = view;
        const region = mark && {
          x: x + (mark.region.x / 100) * file.width * scale,
          y: y + (mark.region.y / 100) * file.height * scale,
          width: (mark.region.width / 100) * file.width * scale,
          height: (mark.region.height / 100) * file.height * scale,
        };
        return (
          <div
            key={assetId}
            style={{
              position: "absolute",
              left: card.x,
              top: card.y,
              width: card.width,
              height: card.height,
              opacity,
              transform: isNewest ? `translateY(${(1 - opacity) * 60 * theme.motion.rise}px)` : "none",
              borderRadius: 22,
              backgroundColor: theme.colors.sheet,
              boxShadow: isNewest ? "0 20px 54px rgba(40, 32, 18, 0.3)" : "0 8px 22px rgba(40, 32, 18, 0.18)",
            }}
          >
            <div style={{ position: "absolute", inset: 0, overflow: "hidden", borderRadius: 22 }}>
              <Img
                src={file.url}
                style={{ position: "absolute", left: 0, top: 0, width: file.width, height: file.height, maxWidth: "none", transformOrigin: "0 0", transform: `translate(${x}px, ${y}px) scale(${scale})` }}
              />
              {region && mark.as === "highlight" && (
                <div style={{ position: "absolute", left: region.x - 8, top: region.y - 4, width: (region.width + 16) * drawn, height: region.height + 8, backgroundColor: theme.colors.marker, mixBlendMode: "multiply" }} />
              )}
              <div style={{ position: "absolute", inset: 0, backgroundColor: "#FFFFFF", opacity: 0.42 * dim }} />
            </div>
            {region && mark.as === "circle" && (
              <svg aria-hidden width={card.width} height={card.height} style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }}>
                <Stroke path={isDrawn ? ring(region) : frameOf(region)} drawn={drawn} color={accent} width={isNewest ? 11 : 11 - 5 * dim} />
              </svg>
            )}
          </div>
        );
      })}
      {isDrawn && from && to && (
        <svg aria-hidden style={{ position: "absolute", left: 0, top: 0, overflow: "visible" }} width={1} height={1}>
          <Arrow from={from} to={to} isWide={isWideAt(newest)} drawn={isReturning ? 1 : arrive(frame, partFrames[newest]! + 6, 10, endFrame)} color={accent} />
        </svg>
      )}
    </>
  );
}

/** Drawn round a part by hand, so it does not close exactly. */
function ring({ x, y, width, height }: Box): string {
  const [rx, ry] = [width / 2 + 22, height / 2 + 18];
  const [cx, cy] = [x + width / 2, y + height / 2];
  return [
    `M${cx + rx * 0.72} ${cy - ry * 0.92}`,
    `C ${cx - rx * 0.2} ${cy - ry * 1.32}, ${cx - rx * 1.18} ${cy - ry * 0.8}, ${cx - rx * 1.04} ${cy + ry * 0.1}`,
    `C ${cx - rx * 0.9} ${cy + ry * 1.1}, ${cx + rx * 0.5} ${cy + ry * 1.22}, ${cx + rx * 0.98} ${cy + ry * 0.36}`,
    `C ${cx + rx * 1.24} ${cy - ry * 0.4}, ${cx + rx * 0.5} ${cy - ry * 1.16}, ${cx - rx * 0.2} ${cy - ry * 1.02}`,
  ].join(" ");
}

/** A plain frame round a part. */
function frameOf({ x, y, width, height }: Box): string {
  const [left, top, right, bottom, r] = [x - 14, y - 12, x + width + 14, y + height + 12, 16];
  return `M${left + r} ${top} H ${right - r} Q ${right} ${top}, ${right} ${top + r} V ${bottom - r} Q ${right} ${bottom}, ${right - r} ${bottom} H ${left + r} Q ${left} ${bottom}, ${left} ${bottom - r} V ${top + r} Q ${left} ${top}, ${left + r} ${top}`;
}

/** From the earlier picture to the newest, across the edge between them. */
function Arrow({ from, to, isWide, drawn, color }: { from: Box; to: Box; isWide: boolean; drawn: number; color: string }) {
  const start = isWide
    ? { x: from.x + from.width * 0.72, y: from.y + from.height - 8 }
    : { x: from.x + from.width * 0.55, y: from.y - 14 };
  const end = isWide ? { x: to.x + to.width * 0.8, y: to.y + 26 } : { x: to.x + 30, y: Math.max(to.y + 70, start.y + 20) };
  const bend = isWide ? { x: end.x + 60, y: start.y } : { x: (start.x + end.x) / 2, y: Math.min(start.y, end.y) - 70 };
  const angle = Math.atan2(end.y - bend.y, end.x - bend.x);
  const tip = (turn: number) => `${end.x - 40 * Math.cos(angle + turn)} ${end.y - 40 * Math.sin(angle + turn)}`;
  return (
    <>
      <Stroke path={`M${start.x} ${start.y} Q ${bend.x} ${bend.y}, ${end.x} ${end.y}`} drawn={Math.min(1, drawn * 1.3)} color={color} width={10} />
      <Stroke path={`M${tip(0.5)} L ${end.x} ${end.y} L ${tip(-0.5)}`} drawn={Math.max(0, drawn * 4 - 3)} color={color} width={10} />
    </>
  );
}
