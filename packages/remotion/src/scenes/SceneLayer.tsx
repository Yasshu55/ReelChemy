import { type EdlV1, partsOf, placeWords, rowsOf, type Scene, type SceneElement } from "@reelchemy/edl";
import { useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { speakerPlacement } from "../captions/placement.ts";
import { textColors } from "../theme.ts";
import { Card } from "./Card.tsx";
import { Chat } from "./Chat.tsx";
import { Clip } from "./Clip.tsx";
import { comparisonUnits, Comparison } from "./Comparison.tsx";
import { Contrast } from "./Contrast.tsx";
import { Curve } from "./Curve.tsx";
import type { ElementProps } from "./element.ts";
import { Evidence } from "./Evidence.tsx";
import { Figure } from "./Figure.tsx";
import { Icons } from "./Icons.tsx";
import { List } from "./List.tsx";
import { Paper } from "./Paper.tsx";
import { PaperStack } from "./PaperStack.tsx";
import { Phrase } from "./Phrase.tsx";
import { type AssetFiles, Picture } from "./Picture.tsx";
import { type Box, cameraAt, leaveFrame, MOVE_FRAMES, movingInto, opensOnFootage, panelAt, type Shot, shotIndexAt, type Shots, speakerFills, speakerSurface, type Stage } from "./stage.ts";
import { Steps } from "./Steps.tsx";
import { Takeaway } from "./Takeaway.tsx";
import { Heading, HEADING_HEIGHT } from "./Heading.tsx";

const GAP = 28;
/** Graphics leave this fast when another graphic follows. */
const LEAVE_FRAMES = 5;

/** What an element needs of the height, next to the others in its scene. */
function weightOf(element: SceneElement): number {
  if (element.kind === "comparison") return comparisonUnits(element);
  if (element.kind === "list") return element.rows.length * 1.3;
  if (element.kind === "figure" || element.kind === "phrase") return 4;
  if (element.kind === "chat") return element.rows.length * 1.8;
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

/** Beside the speaker a takeaway takes the place of the caption, clear of the face. */
export function captionArea(style: EdlV1["captionStyle"], stage: Stage): Box {
  const { center, height, left, right } = speakerPlacement(style, stage);
  const x = (left / 100) * stage.width;
  return { x, width: stage.width - x - (right / 100) * stage.width, y: (center / 100) * stage.height - height / 2, height };
}

/** Whether an earlier scene that this one refers to already showed the element. */
function returns(element: SceneElement, scene: Scene, scenes: readonly Scene[]): boolean {
  const earlier = scenes.find(({ id }) => id === scene.returnsTo);
  return earlier?.elements.some((other) => JSON.stringify(other) === JSON.stringify(element)) ?? false;
}

function Elements({ shot, stage, scene, edl, assets, frame, leavesAt }: SceneProps & { frame: number; leavesAt: number }) {
  const starts = useMemo(() => new Map(placeWords(edl).map(({ word, startFrame }) => [word.id, { ...word, startFrame }])), [edl]);
  const { theme, layouts } = stage;
  const isPaper = shot.layout !== "speaker";
  const surface = isPaper ? "paper" : speakerSurface(stage);
  const { panel } = layouts[shot.layout];
  const area = { ...stage.layouts[shot.layout].graphic };
  if (scene.heading !== null) {
    area.y += HEADING_HEIGHT;
    area.height -= HEADING_HEIGHT;
  }
  const boxes = divide(area, scene.elements);
  const wordsOf = (ids: readonly string[] | null) => (ids ?? []).flatMap((id) => starts.get(id) ?? []);
  const accent = textColors(edl.captionStyle, "paper", theme).focus;
  const isNamed = scene.elements.some(({ kind }) => kind === "takeaway");
  /** A part without a reveal is there from the start. */
  const partFrame = (element: number, part: number) => {
    const at = scene.reveals.findIndex((reveal) => reveal.element === element && reveal.part === part);
    return shot.revealFrames[at] ?? shot.startFrame;
  };
  /** Rows and marks without a reveal come with what they belong to. */
  const partFrames = (element: SceneElement, index: number) =>
    Array.from({ length: partsOf(element) }, (_, part) => {
      const row = rowsOf(element)?.[part];
      if (!row) return partFrame(index, part);
      const isNamedPart = scene.reveals.some((reveal) => reveal.element === index && reveal.part === part);
      return isNamedPart ? partFrame(index, part) : (wordsOf(row)[0]?.startFrame ?? shot.startFrame);
    });
  return (
    <>
      {scene.heading !== null && (
        <Heading text={scene.heading} surface={surface} theme={theme} box={stage.layouts[shot.layout].graphic} frame={frame} startFrame={shot.startFrame} endFrame={shot.endFrame} />
      )}
      {scene.elements.map((element, index) => {
        const props: ElementProps = {
          box: boxes[index]!,
          frame,
          startFrame: partFrame(index, 0),
          endFrame: shot.endFrame,
          isReturning: returns(element, scene, edl.scenes ?? []),
          accent,
          theme,
        };
        const rows = { rows: (rowsOf(element) ?? []).map(wordsOf), partFrames: partFrames(element, index) };
        switch (element.kind) {
          case "phrase": {
            const big = new Set(element.wordIds.flatMap((id, position) => (element.bigWordIds.includes(id) ? [position] : [])));
            return <Phrase key={index} {...props} words={wordsOf(element.wordIds)} big={big} />;
          }
          case "contrast":
            return <Contrast key={index} {...props} {...rows} element={element} />;
          case "steps":
            return <Steps key={index} {...props} {...rows} element={element} />;
          case "curve":
            return <Curve key={index} {...props} {...rows} element={element} />;
          case "icons":
            return <Icons key={index} {...props} {...rows} element={element} />;
          case "chat":
            return <Chat key={index} {...props} {...rows} element={element} />;
          case "paper_stack":
            return <PaperStack key={index} {...props} />;
          case "asset":
            return <Picture key={index} {...props} element={element} file={assets?.[element.assetId]} />;
          case "comparison":
            return <Comparison key={index} {...props} element={element} facts={edl.facts ?? []} partFrames={partFrames(element, index)} isNamed={isNamed} />;
          case "evidence":
            return <Evidence key={index} {...props} element={element} files={assets} partFrames={partFrames(element, index)} />;
          case "figure":
            return <Figure key={index} {...props} element={element} fact={edl.facts?.find(({ id }) => id === element.factId)} label={wordsOf(element.labelWordIds)} />;
          case "list":
            return <List key={index} {...props} {...rows} element={element} />;
          case "card":
            return <Card key={index} {...props} box={stage.cardArea(edl.captionStyle.positionY)} element={element} words={wordsOf(element.wordIds)} detail={wordsOf(element.detailWordIds)} />;
          case "clip": {
            const isBand = shot.layout === "band" && element.treatment === "full";
            const isOpening = index === 0 && opensOnFootage(shot);
            return <Clip key={index} {...props} {...(isBand ? { box: stage.bandArea, radius: panel?.radius ?? 0 } : {})} {...(isOpening ? { isReturning: true, startFrame: Math.max(0, shot.startFrame - MOVE_FRAMES) } : {})} element={element} file={assets?.[element.assetId]} />;
          }
          case "giant":
          case "takeaway": {
            // The next caption needs the same place.
            const lastFrame = wordsOf(element.wordIds).at(-1)?.startFrame ?? shot.startFrame;
            const next = Math.min(...[...starts.values()].map(({ startFrame }) => startFrame).filter((start) => start > lastFrame));
            const endFrame = isPaper ? shot.endFrame : Math.min(next, leavesAt);
            if (!isPaper && frame >= endFrame) return null;
            return (
              <Takeaway
                key={index}
                {...props}
                {...(isPaper ? {} : { box: captionArea(edl.captionStyle, stage), endFrame })}
                words={wordsOf(element.wordIds)}
                style={edl.captionStyle}
                surface={surface}
              />
            );
          }
        }
      })}
    </>
  );
}

interface SceneProps {
  shot: Shot;
  stage: Stage;
  scene: Scene;
  edl: EdlV1;
  assets: AssetFiles | undefined;
}

interface LayerProps {
  shots: Shots;
  edl: EdlV1;
  assets?: AssetFiles | undefined;
  on: "paper" | "footage";
  /** The scenes whose words are behind the speaker, which another layer draws. */
  behind?: ReadonlySet<string>;
}

/**
 * The graphics at a frame. Those on paper lie under the speaker's window,
 * which uncovers them on the way in and covers them on the way out. Those of
 * the speaker layout lie on the picture.
 */
export function Graphics({ shots, edl, assets, on, behind, frame }: LayerProps & { frame: number }) {
  const { stage } = shots;
  const index = shotIndexAt(shots, frame);
  const shot = shots[index];
  if (!shot) return null;
  const isPaper = ({ layout }: Shot) => layout !== "speaker";
  const { index: goal, isMoving, since } = movingInto(shots, frame);
  // While the window moves, what it uncovers or covers is still behind it.
  const before = index > 0 && (isMoving || frame < shot.startFrame + LEAVE_FRAMES) ? shots[index - 1] : undefined;
  const shown = [goal === index ? before : undefined, shot].filter(
    (one): one is Shot => one !== undefined && isPaper(one) === (on === "paper"),
  );
  const { window } = cameraAt(shots, frame);
  // Also when a short shot passes while the window is still on its way.
  const isUncovered = on === "paper" && (window.width < stage.width || window.height < stage.height);
  if (shown.length === 0 && !isUncovered) return null;
  const opening = on === "paper" && goal !== index && opensOnFootage(shots[goal]!) ? shots[goal] : undefined;

  // Uncovered graphics must make room at once, covered ones just wait.
  const isCovered = on === "paper" && !isPaper(shot);
  const fade = (from: number) => Math.max(0, 1 - (frame - from + 1) / LEAVE_FRAMES);
  // A window or a card that changes its size would cut through what is still there. A
  // speaker who fills the picture covers the graphics instead, so those can wait.
  const { theme } = stage;
  const goesEarly = (from: Shot, to: Shot) =>
    from.layout !== to.layout && (on === "paper" && isPaper(to) ? theme.graphics.panel !== null : !speakerFills(stage));
  const left = before && goesEarly(before, shot) ? 0 : isCovered ? 1 : fade(shot.startFrame);
  const leaving = goal !== index && goesEarly(shot, shots[goal]!) ? fade(since) : 1;
  const panel = on === "paper" ? panelAt(shots, frame) : null;
  return (
    <>
      {on === "paper" && <Paper theme={theme} />}
      {panel && (
        <div
          style={{
            position: "absolute",
            left: panel.x,
            top: panel.y,
            width: panel.width,
            height: panel.height,
            borderRadius: panel.radius,
            backgroundColor: theme.colors.sheet,
            boxShadow: "0 16px 44px rgba(40, 36, 24, 0.16)",
            opacity: panel.opacity,
          }}
        />
      )}
      {shown.map((one) => {
        const opacity = one === shot ? leaving : left;
        if (!one.scene || opacity === 0 || behind?.has(one.scene.id)) return null;
        return (
          <div key={one.scene.id} style={{ position: "absolute", inset: 0, opacity }}>
            <Elements shot={one} stage={stage} scene={one.scene} edl={edl} assets={assets} frame={frame} leavesAt={leaveFrame(shots, one)} />
          </div>
        );
      })}
      {opening?.scene && (
        <div key={opening.scene.id} style={{ position: "absolute", inset: 0 }}>
          <Elements shot={opening} stage={stage} scene={opening.scene} edl={edl} assets={assets} frame={frame} leavesAt={opening.endFrame} />
        </div>
      )}
    </>
  );
}

export function SceneLayer(props: LayerProps) {
  return <Graphics {...props} frame={useCurrentFrame()} />;
}
