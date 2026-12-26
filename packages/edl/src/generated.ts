import { sceneStatus } from "./scenes.ts";
import type { EdlV1, Scene, SceneElement } from "./schema.ts";
import { placeWords } from "./timeline.ts";

/*
 * A film of motion graphics is drawn once, for one length, one size and one
 * look (SPEC.md §7.10). `timing` names all of that. After an edit that moves
 * the words or changes the look it no longer agrees, and the built-in element
 * is drawn instead. Undoing the edit brings the film back.
 */

/** 15 seconds. A longer scene has no film. */
export const MAX_GRAPHIC_FRAMES = 450;

export type Generated = Extract<SceneElement, { kind: "generated" }>;

/** A word with the frames, counted from the start of the scene, in which it is said. */
export interface SaidWord {
  text: string;
  startFrame: number;
  endFrame: number;
}

export interface GeneratedPlan {
  scene: Scene;
  element: Generated;
  durationInFrames: number;
  words: SaidWord[];
  /** The value of `timing` for a film that fits. */
  timing: string;
}

/** FNV-1a with 64 bits. It only has to notice a change, not to resist anybody. */
function hash(text: string): string {
  let value = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) value = BigInt.asUintN(64, (value ^ BigInt(text.charCodeAt(index))) * 0x100000001b3n);
  return value.toString(16).padStart(16, "0");
}

/** The same text for the same content. A database gives the fields of an object back in another order. */
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item,
  );

/** What each generated graphic of an edit has to be drawn for. Scenes that do not play have none. */
export function generatedPlans(edl: EdlV1): GeneratedPlan[] {
  const wanted = (edl.scenes ?? []).flatMap((scene) => scene.elements.flatMap((element) => (element.kind === "generated" ? [{ scene, element }] : [])));
  if (wanted.length === 0) return [];
  const status = sceneStatus(edl);
  const placed = new Map(placeWords(edl).map((one) => [one.word.id, one]));
  const { width, height } = edl.meta;
  const { colors, background, graphics, layouts, captions } = edl.style ?? {};
  const { textColor, highlightColor } = edl.captionStyle;
  return wanted.flatMap(({ scene, element }) => {
    const state = status.get(scene.id);
    if (!state?.active) return [];
    const durationInFrames = state.endFrame - state.startFrame;
    const words = element.wordIds.flatMap((id): SaidWord[] => {
      const found = placed.get(id);
      return found ? [{ text: found.word.text, startFrame: found.startFrame - state.startFrame, endFrame: found.endFrame - state.startFrame }] : [];
    });
    // The boxes of a style are part of it, because they decide the size of the film.
    const look = { width, height, layout: scene.layout, colors, background, graphics, layouts, uppercase: captions?.uppercase, textColor, highlightColor };
    return [{ scene, element, durationInFrames, words, timing: `v1-${hash(canonical({ durationInFrames, words, look }))}` }];
  });
}

/**
 * The edit as it is drawn: a film that does not fit has given way to the
 * built-in element.
 *
 * @param showsFilms false where transparent films cannot be played
 */
export function drawnEdit(edl: EdlV1, showsFilms = true): EdlV1 {
  if (!edl.scenes?.some(({ elements }) => elements.some(({ kind }) => kind === "generated"))) return edl;
  const fitting = new Set(showsFilms ? generatedPlans(edl).filter(({ element, timing }) => element.timing === timing).map(({ element }) => element) : []);
  const scenes = edl.scenes.map((scene) => ({
    ...scene,
    elements: scene.elements.map((element) => (element.kind === "generated" && !fitting.has(element) ? element.instead : element)),
  }));
  return { ...edl, scenes };
}
