import { type EdlV1, partsOf, placeWords, rowsOf, type Scene, type SceneElement } from "@reelchemy/edl";
import { useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { speakerPlacement } from "../captions/placement.ts";
import { textColors, type Theme } from "../theme.ts";
import { chaptersIn, writeCount } from "./chapters.ts";
import { Chapter } from "./Chapter.tsx";
import { Card } from "./Card.tsx";
import { Chat } from "./Chat.tsx";
import { Clip, type ClipLabel } from "./Clip.tsx";
import { comparisonUnits, Comparison } from "./Comparison.tsx";
import { Contrast } from "./Contrast.tsx";
import { Curve } from "./Curve.tsx";
import type { ElementProps } from "./element.ts";
import { Evidence } from "./Evidence.tsx";
import { Figure } from "./Figure.tsx";
import { Icons } from "./Icons.tsx";
import { List } from "./List.tsx";
import { Paper } from "./Paper.tsx";
import { placeStack } from "./stack.ts";
import { PaperStack } from "./PaperStack.tsx";
import { Phrase } from "./Phrase.tsx";
import { type AssetFiles, Picture } from "./Picture.tsx";
import { arrive, type Box, cameraAt, leaveFrame, MOVE_FRAMES, movingInto, opensOnFootage, panelAt, type Shot, shotIndexAt, type Shots, speakerFills, speakerSurface, type Stage } from "./stage.ts";
import { Steps } from "./Steps.tsx";
import { Takeaway } from "./Takeaway.tsx";
import { writeLine } from "./words.ts";
import { Heading, headingHeight } from "./Heading.tsx";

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

/** Whether an element writes only on small cards of its own. */
const isTiled = ({ kind }: SceneElement, { graphics }: Theme) =>
  kind === "steps" || kind === "contrast" || kind === "chat" || kind === "card" || (kind === "list" && graphics.rows === "cards");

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

/** Clips come over this many frames, and the others make room. */
const ROOM_FRAMES = 11;

function Elements({ shot, shots, scene, edl, assets, frame, leavesAt }: SceneProps & { frame: number; leavesAt: number }) {
  const { stage } = shots;
  const starts = useMemo(() => new Map(placeWords(edl).map(({ word, startFrame }) => [word.id, { ...word, startFrame }])), [edl]);
  const chapters = useMemo(() => chaptersIn(shots, edl.words), [shots, edl.words]);
  const { layouts } = stage;
  const isPaper = shot.layout !== "speaker";
  const surface = isPaper ? "paper" : speakerSurface(stage);
  const { panel, theme, tiles } = layouts[shot.layout];
  const area = { ...stage.layouts[shot.layout].graphic };
  /** A style in capitals writes its graphics in them too. */
  const wordsOf = (ids: readonly string[] | null) =>
    (ids ?? []).flatMap((id) => {
      const word = starts.get(id);
      return word ? [theme.captions.uppercase ? { ...word, text: word.text.toUpperCase() } : word] : [];
    });
  const own = chapters.find((chapter) => chapter.shot.scene === scene);
  /** The part of the video that this scene belongs to, if its title stays. */
  const part = theme.graphics.chapter === "stays" && !panel && ["graphic", "split", "corner"].includes(shot.layout) ? chapters.findLast((chapter) => chapter.shot.startFrame < shot.startFrame) : undefined;
  const label = scene.heading === null && part && !own ? writeCount(part) : "";
  const heading = scene.heading ?? (part && !own ? writeLine(wordsOf(part.wordIds)) : null);
  if (heading !== null) {
    const height = headingHeight(theme, label);
    area.y += height;
    area.height -= height;
  }
  const boxes = divide(area, scene.elements);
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
  // Only clips that fill the picture can be several. A clip without a reveal comes with its words.
  const isStack = shot.layout === "cover" && scene.elements.length > 1;
  const clipFrame = (index: number) => {
    const element = scene.elements[index];
    const hasReveal = scene.reveals.some((reveal) => reveal.element === index);
    const said = element?.kind === "clip" ? wordsOf(element.labelWordIds ?? null)[0]?.startFrame : undefined;
    return isStack && !hasReveal && index > 0 && said !== undefined ? said : partFrame(index, 0);
  };
  const isOpening = opensOnFootage(shot);
  const stack = isStack ? placeStack(scene.elements.map((_, index) => (index === 0 && isOpening ? 1 : arrive(frame, clipFrame(index), ROOM_FRAMES, shot.endFrame))), stage) : null;
  const labelOf = (ids: readonly string[] | null | undefined): ClipLabel => {
    const { fontSize, positionY, uppercase, textColor, highlightColor } = edl.captionStyle;
    const middle = (positionY / 100) * stage.height;
    // Two lines, one of them with the words that matter, and some air.
    const half = fontSize * (0.7 * (1 + Math.max(1.25, theme.captions.focus.scale)) + 0.4);
    return {
      words: wordsOf(ids ?? null),
      color: theme.colors.shine ? highlightColor : textColor,
      uppercase: uppercase || theme.captions.focus.uppercase,
      caption: shot.layout !== "cover" || layouts.cover.caption ? null : { top: middle - half, bottom: middle + half },
    };
  };
  return (
    <>
      {heading !== null && (
        <Heading text={heading} label={label} surface={surface} theme={theme} box={stage.layouts[shot.layout].graphic} frame={frame} startFrame={shot.startFrame} endFrame={shot.endFrame} />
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
          ...(isTiled(element, theme) ? { theme: tiles, accent: textColors(edl.captionStyle, "paper", tiles).focus } : {}),
        };
        const rows = { rows: (rowsOf(element) ?? []).map(wordsOf), partFrames: partFrames(element, index) };
        switch (element.kind) {
          case "chapter":
            return own && <Chapter key={index} {...props} chapter={own} words={wordsOf(element.wordIds)} uppercase={edl.captionStyle.uppercase || theme.captions.focus.uppercase} />;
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
            const isCard = shot.layout === "cover" && theme.graphics.clips === "cards";
            const place = stack?.[index];
            if (place && Math.min(place.width, place.height) < 1) return null;
            return (
              <Clip
                key={index}
                {...props}
                {...(isBand ? { box: stage.bandArea, radius: panel?.radius ?? 0 } : {})}
                {...(isCard ? { radius: theme.window.radius ?? 28 } : {})}
                {...(place ? { box: place, startFrame: clipFrame(index), isReturning: true } : {})}
                {...(index === 0 && isOpening ? { isReturning: true, startFrame: Math.max(0, shot.startFrame - MOVE_FRAMES) } : {})}
                element={element}
                file={assets?.[element.assetId]}
                label={element.treatment === "full" ? labelOf(element.labelWordIds) : undefined}
              />
            );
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
  shots: Shots;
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
  const { window, opacity: seen } = cameraAt(shots, frame);
  // Also when a short shot passes while the window is still on its way.
  const isUncovered = on === "paper" && (window.width < stage.width || window.height < stage.height || seen < 1);
  if (shown.length === 0 && !isUncovered) return null;
  const opening = on === "paper" && goal !== index && opensOnFootage(shots[goal]!) ? shots[goal] : undefined;

  // Uncovered graphics must make room at once, covered ones just wait.
  const isCovered = on === "paper" && !isPaper(shot);
  const fade = (from: number) => Math.max(0, 1 - (frame - from + 1) / LEAVE_FRAMES);
  // A window or a card that changes its size would cut through what is still there, and
  // the next graphic would be written over it. A speaker who fills the picture covers the graphics instead, so those can wait.
  const { theme } = stage;
  const goesEarly = (from: Shot, to: Shot) =>
    from.layout !== to.layout && ((on === "paper" && isPaper(to)) || !speakerFills(stage));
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
            backgroundColor: theme.graphics.onSheet.sheet ?? theme.colors.sheet,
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
            <Elements shot={one} shots={shots} scene={one.scene} edl={edl} assets={assets} frame={frame} leavesAt={leaveFrame(shots, one)} />
          </div>
        );
      })}
      {opening?.scene && (
        <div key={opening.scene.id} style={{ position: "absolute", inset: 0 }}>
          <Elements shot={opening} shots={shots} scene={opening.scene} edl={edl} assets={assets} frame={frame} leavesAt={opening.endFrame} />
        </div>
      )}
    </>
  );
}

export function SceneLayer(props: LayerProps) {
  return <Graphics {...props} frame={useCurrentFrame()} />;
}
