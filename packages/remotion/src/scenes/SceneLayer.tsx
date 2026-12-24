import { type EdlV1, placeWords, type Scene, type SceneElement } from "@reelchemy/edl";
import { useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { comparisonUnits, Comparison } from "./Comparison.tsx";
import type { ElementProps } from "./element.ts";
import { Paper } from "./Paper.tsx";
import { PaperStack } from "./PaperStack.tsx";
import { type AssetFiles, Picture } from "./Picture.tsx";
import { type Box, LAYOUTS, movingInto, type Shot, shotIndexAt } from "./stage.ts";
import { Takeaway } from "./Takeaway.tsx";
import { Heading, HEADING_HEIGHT } from "./Heading.tsx";

const GAP = 28;
/** Graphics leave this fast when another graphic follows. */
const LEAVE_FRAMES = 5;

/** What an element needs of the height, next to the others in its scene. */
function weightOf(element: SceneElement): number {
  if (element.kind === "comparison") return comparisonUnits(element);
  return element.kind === "takeaway" ? 2.2 : 5;
}

/** Divides the graphic area, from top to bottom. */
export function divide(area: Box, elements: readonly SceneElement[]): Box[] {
  const total = elements.reduce((sum, element) => sum + weightOf(element), 0);
  const free = area.height - GAP * (elements.length - 1);
  let y = area.y;
  return elements.map((element) => {
    const height = (free * weightOf(element)) / total;
    const box = { ...area, y, height };
    y += height + GAP;
    return box;
  });
}

/** Whether an earlier scene that this one refers to already showed the element. */
function returns(element: SceneElement, scene: Scene, scenes: readonly Scene[]): boolean {
  const earlier = scenes.find(({ id }) => id === scene.returnsTo);
  return earlier?.elements.some((other) => JSON.stringify(other) === JSON.stringify(element)) ?? false;
}

function Elements({ shot, scene, edl, assets, frame }: SceneProps & { frame: number }) {
  const starts = useMemo(() => new Map(placeWords(edl).map(({ word, startFrame }) => [word.id, { ...word, startFrame }])), [edl]);
  const isPaper = shot.layout !== "speaker";
  const area = { ...LAYOUTS[shot.layout].graphic };
  if (scene.heading !== null) {
    area.y += HEADING_HEIGHT;
    area.height -= HEADING_HEIGHT;
  }
  const boxes = divide(area, scene.elements);
  const isNamed = scene.elements.some(({ kind }) => kind === "takeaway");
  /** A part without a reveal is there from the start. */
  const partFrame = (element: number, part: number) => {
    const at = scene.reveals.findIndex((reveal) => reveal.element === element && reveal.part === part);
    return shot.revealFrames[at] ?? shot.startFrame;
  };
  return (
    <>
      {scene.heading !== null && (
        <Heading text={scene.heading} surface={isPaper ? "paper" : "footage"} box={LAYOUTS[shot.layout].graphic} frame={frame} startFrame={shot.startFrame} endFrame={shot.endFrame} />
      )}
      {scene.elements.map((element, index) => {
        const props: ElementProps = {
          box: boxes[index]!,
          frame,
          startFrame: partFrame(index, 0),
          endFrame: shot.endFrame,
          isReturning: returns(element, scene, edl.scenes ?? []),
        };
        switch (element.kind) {
          case "paper_stack":
            return <PaperStack key={index} {...props} />;
          case "asset":
            return <Picture key={index} {...props} element={element} file={assets?.[element.assetId]} />;
          case "comparison": {
            const parts = element.factIds.length + (element.result ? 1 : 0);
            const partFrames = Array.from({ length: parts }, (_, part) => partFrame(index, part));
            return <Comparison key={index} {...props} element={element} facts={edl.facts ?? []} partFrames={partFrames} isNamed={isNamed} />;
          }
          case "takeaway":
            return (
              <Takeaway
                key={index}
                {...props}
                words={element.wordIds.flatMap((id) => starts.get(id) ?? [])}
                style={edl.captionStyle}
                surface={isPaper ? "paper" : "footage"}
              />
            );
        }
      })}
    </>
  );
}

interface SceneProps {
  shot: Shot;
  scene: Scene;
  edl: EdlV1;
  assets: AssetFiles | undefined;
}

interface LayerProps {
  shots: readonly Shot[];
  edl: EdlV1;
  assets?: AssetFiles | undefined;
  on: "paper" | "footage";
}

/**
 * The graphics at a frame. Those on paper lie under the speaker's window,
 * which uncovers them on the way in and covers them on the way out. Those of
 * the speaker layout lie on the picture.
 */
export function Graphics({ shots, edl, assets, on, frame }: LayerProps & { frame: number }) {
  const index = shotIndexAt(shots, frame);
  const shot = shots[index];
  if (!shot) return null;
  const isPaper = ({ layout }: Shot) => layout !== "speaker";
  const { index: goal, isMoving } = movingInto(shots, frame);
  // While the window moves, what it uncovers or covers is still behind it.
  const before = index > 0 && (isMoving || frame < shot.startFrame + LEAVE_FRAMES) ? shots[index - 1] : undefined;
  const shown = [goal === index ? before : undefined, shot].filter(
    (one): one is Shot => one !== undefined && isPaper(one) === (on === "paper"),
  );
  const isUncovered = on === "paper" && isMoving && isPaper(shots[goal]!);
  if (shown.length === 0 && !isUncovered) return null;

  // Uncovered graphics must make room at once, covered ones just wait.
  const isCovered = on === "paper" && !isPaper(shot);
  const left = isCovered ? 1 : Math.max(0, 1 - (frame - shot.startFrame + 1) / LEAVE_FRAMES);
  return (
    <>
      {on === "paper" && <Paper />}
      {shown.map((one) => {
        const opacity = one === shot ? 1 : left;
        if (!one.scene || opacity === 0) return null;
        return (
          <div key={one.scene.id} style={{ position: "absolute", inset: 0, opacity }}>
            <Elements shot={one} scene={one.scene} edl={edl} assets={assets} frame={frame} />
          </div>
        );
      })}
    </>
  );
}

export function SceneLayer(props: LayerProps) {
  return <Graphics {...props} frame={useCurrentFrame()} />;
}
