// What the review of a suggested edit shows, SPEC.md §6.7. The browser tries
// out the ideas with the same code that the server approves them with.
import { applyGroups, fitsCorner, type Group, groupAt, isSwappable, type Plan, type PlanContext, sceneOf, withNeeds } from "@reelchemy/editorial";
import {
  assetIdsOf,
  builtIn,
  buildSchedule,
  type EdlV1,
  extractFacts,
  type Fact,
  type KeepSegment,
  placeWords,
  readComparison,
  type Scene,
  type Transition,
  type WordToken,
} from "@reelchemy/edl";
import { writeFigure } from "@reelchemy/remotion";

type SceneIdea = Omit<Scene, "id">;

/** What the chosen ideas give together, or the one that does not work with them. */
export function tryIdeas(context: PlanContext, plan: Plan, chosen: ReadonlySet<string>) {
  const { result } = applyGroups(context, plan, chosen);
  if (result.ok) return { edl: result.edl, faultyId: null };
  return { edl: null, faultyId: groupAt(plan.groups, result.error.operationIndex)?.id ?? "" };
}

/** Chooses an idea with those it needs, or drops it with those that need it. */
export function toggleIdea({ groups }: Plan, chosen: ReadonlySet<string>, id: string): Set<string> {
  if (!chosen.has(id)) return withNeeds(groups, chosen, id);
  const next = new Set(chosen);
  const drop = (one: string) => {
    next.delete(one);
    for (const group of groups) if (next.has(group.id) && group.needs.includes(one)) drop(group.id);
  };
  drop(id);
  return next;
}

/* ------------------------------- Listening -------------------------------- */

export interface Passage {
  startFrame: number;
  /** The last frame that is played. */
  endFrame: number;
}
/** Enough to hear how the speaker gets there and goes on. */
const CONTEXT_FRAMES = 40;

function keptFrames(keepSegments: readonly KeepSegment[]): Set<number> {
  return new Set(
    buildSchedule(keepSegments).ranges.flatMap(({ sourceStartFrame, sourceEndFrame }) =>
      Array.from({ length: sourceEndFrame - sourceStartFrame }, (_, i) => sourceStartFrame + i),
    ),
  );
}

/** Where to listen to a change of the cuts, before and after it. Null without one. */
export function changedPassage(before: Pick<EdlV1, "keepSegments">, after: Pick<EdlV1, "keepSegments">) {
  const [old, now] = [keptFrames(before.keepSegments), keptFrames(after.keepSegments)];
  const changed = [...[...old].filter((frame) => !now.has(frame)), ...[...now].filter((frame) => !old.has(frame))];
  changed.sort((a, b) => a - b);
  const [first, last] = [changed[0], changed.at(-1)];
  if (first === undefined || last === undefined) return null;
  const passage = (kept: ReadonlySet<number>): Passage => {
    const frames = [...kept];
    const until = (sourceFrame: number) => frames.filter((frame) => frame < sourceFrame).length;
    return {
      startFrame: Math.max(0, until(first) - CONTEXT_FRAMES),
      endFrame: Math.min(kept.size - 1, until(last + 1) + CONTEXT_FRAMES),
    };
  };
  return { before: passage(old), after: passage(now) };
}

/* -------------------------------- In words --------------------------------- */

/** Without the mark that ends the sentence, because it goes into another one. */
const quote = (text: string) => `“${text.replace(/[.,;:!?…।]+$/u, "")}”`;

/** Words that follow each other make one phrase. */
export function phrasesOf(words: readonly WordToken[], ids: ReadonlySet<string>): string[] {
  const phrases: string[][] = [];
  words.forEach((word, index) => {
    if (!ids.has(word.id)) return;
    if (index > 0 && ids.has(words[index - 1]!.id)) phrases.at(-1)!.push(word.text);
    else phrases.push([word.text]);
  });
  return phrases.map((phrase) => phrase.join(" "));
}

export interface Line {
  label: string;
  text: string;
}

const LAYOUT: Record<Scene["layout"], string> = {
  speaker: "You fill the picture.",
  split: "You below the graphic.",
  corner: "You small in the corner.",
  graphic: "Only the graphic, with your voice.",
  band: "You below, as wide as the picture.",
  cover: "Only clips, with your voice.",
};
export const TRANSITION_NAMES: Record<Transition, string> = { cut: "Cut", fade: "Fade", slide: "Slide", zoom: "Zoom" };
const BEGINS: Record<Transition, string> = {
  cut: "At once, with a cut.",
  fade: "The old picture fades out and the new one in.",
  slide: "Slides in from the right.",
  zoom: "Comes closer into its place.",
};
const LINE = { rising: "a rising line", falling: "a falling line", flat: "a flat line", peak: "a line that goes up and then down", dip: "a line that goes down and then up", late: "a line that stays flat and then goes up" };
const RESULT = { difference: "the difference", sum: "the sum", ratio: "how many times as much" };

const figure = ({ value, unit }: Fact) => writeFigure(value, unit ?? "").trim();

/** What a scene does, line by line. `edl` is the video with the chosen cuts. */
export function describeScene(
  scene: SceneIdea,
  edl: EdlV1,
  imageOf: (assetId: string) => string,
): Line[] {
  const heard = placeWords(edl).map(({ word }) => word);
  const facts = extractFacts(heard);
  const said = (ids: readonly string[]) => quote(edl.words.flatMap(({ id, text }) => (ids.includes(id) ? [text] : [])).join(" "));
  const lines: Line[] = [];
  const add = (label: string, text: string) => lines.push({ label, text });

  if (scene.elements.some(({ kind }) => kind === "generated")) add("Drawn by AI", "Motion graphics made only for this scene. If the words or the look change later, this takes their place:");
  for (const element of scene.elements.map(builtIn)) {
    if (element.kind === "asset") add("Picture", `“${imageOf(element.assetId)}”${element.treatment === "stack" ? ", as a pile" : ""}`);
    if (element.kind === "paper_stack") add("Picture", "A drawn pile of paper. It stands for paperwork and shows none of yours.");
    if (element.kind === "takeaway") add("Large text", said(element.wordIds));
    if (element.kind === "giant") add("Giant words", `${said(element.wordIds)}, behind you where there is room`);
    if (element.kind === "evidence") {
      const pictures = element.pictures.map(({ assetId, mark }) => `“${imageOf(assetId)}”${mark ? (mark.as === "circle" ? ", with a circle on one spot" : ", with a line highlighted") : ""}`);
      add(pictures.length > 1 ? "Pictures" : "Picture", pictures.join(", then "));
    }
    if (element.kind === "figure") {
      const fact = facts.find(({ id }) => id === element.factId);
      add("Large figure", `${fact ? figure(fact) : ""}${element.labelWordIds ? ` with ${said(element.labelWordIds)}` : ""}${element.grid ? ", and as squares out of a hundred" : ""}`);
    }
    if (element.kind === "list") {
      add("List", element.rows.map(({ wordIds, struck }) => `${said(wordIds)}${struck ? " (crossed out)" : ""}`).join(", "));
    }
    if (element.kind === "phrase") add("Large text", `${said(element.wordIds)}, with ${said(element.bigWordIds)} larger`);
    if (element.kind === "contrast") {
      add("Two sides", element.rows.map(({ wordIds, line, rejected }) => `${said(wordIds)}${rejected ? " (crossed out)" : ""}${line ? `, ${LINE[line]}` : ""}`).join(" against "));
    }
    if (element.kind === "steps") add(element.form === "loop" ? "A circle" : "Steps", element.rows.map(({ wordIds }) => said(wordIds)).join(" → "));
    if (element.kind === "curve") add("Line", `${LINE[element.shape]}, at ${element.rows.map(({ wordIds }) => said(wordIds)).join(" and ")}. It shows a direction and no figures.`);
    if (element.kind === "icons") add("Drawings", element.rows.map(({ wordIds, icon }) => `${said(wordIds)} (${icon})`).join(", "));
    if (element.kind === "chat") add("Messages", element.rows.map(({ wordIds, side }) => `${said(wordIds)}${side === "right" ? " (you)" : ""}`).join(", "));
    if (element.kind === "card") add(element.role === "name" ? "Name" : "Call to action", [element.wordIds, element.detailWordIds].flatMap((ids) => (ids ? [said(ids)] : [])).join(", "));
    if (element.kind === "clip") add("Clip", `“${imageOf(element.assetId)}”${element.labelWordIds ? `, with ${said(element.labelWordIds)} on it` : ""}`);
    if (element.kind === "chapter") add("New part", `${said(element.wordIds)}${element.unit ? `, counted as a ${element.unit}` : ""}`);
    if (element.kind === "comparison") {
      const bars = element.factIds.flatMap((id) => facts.find((fact) => fact.id === id) ?? []);
      const reading = readComparison(element, facts);
      const result = element.result
        ? `, and ${RESULT[element.result.operation]}${reading.ok && reading.result !== null ? `: ${writeFigure(reading.result, element.result.operation === "ratio" ? "time" : reading.unit)}` : ""}`
        : "";
      add("Chart", `Bars for ${bars.map(figure).join(" and ")}${result}.`);
      add("Figures from", bars.map(({ wordIds }) => said(wordIds)).join(" and "));
    }
  }
  if (scene.heading !== null) add("Title", scene.heading);
  add("You", LAYOUT[scene.layout]);
  const { move, wordId } = scene.framing;
  if (move !== "hold") {
    const at = wordId === null ? "" : ` from ${said([wordId])}`;
    add("Movement", move === "push_in" ? `A slow move closer${at}.` : `A quick step closer${wordId === null ? "" : ` at ${said([wordId])}`}.`);
  }
  if (scene.transition) add("Begins", BEGINS[scene.transition]);
  if (scene.reveals.length > 0) {
    add("Appears with", scene.reveals.map(({ wordId }) => said([wordId])).join(", "));
  }
  if (scene.returnsTo !== null) add("Comes back", "The picture of an earlier scene.");
  return lines;
}

/** What a caption idea changes, in the words that are still heard. */
export function describeCaptions({ operations }: Group, edl: EdlV1): Line[] {
  const heard = placeWords(edl).map(({ word }) => word);
  const chosen = (match: (operation: Group["operations"][number]) => string[]) =>
    phrasesOf(heard, new Set(operations.flatMap(match)))
      .map(quote)
      .join(", ");
  const lines = [
    { label: "Stands out", text: chosen((o) => (o.op === "set_word_emphasis" && o.emphasis !== "none" ? o.wordIds : [])) },
    { label: "No longer", text: chosen((o) => (o.op === "set_word_emphasis" && o.emphasis === "none" ? o.wordIds : [])) },
    { label: "Handwriting", text: chosen((o) => (o.op === "set_word_lettering" && o.lettering === "script" ? o.wordIds : [])) },
    { label: "Plain again", text: chosen((o) => (o.op === "set_word_lettering" && o.lettering === "sans" ? o.wordIds : [])) },
  ];
  return lines.filter(({ text }) => text !== "");
}

/** The words of a scene that are still heard. */
export function wordsOf(scene: SceneIdea, edl: EdlV1): WordToken[] {
  const first = edl.words.findIndex(({ id }) => id === scene.firstWordId);
  const last = edl.words.findIndex(({ id }) => id === scene.lastWordId);
  const within = new Set(edl.words.slice(first, last + 1).map(({ id }) => id));
  return placeWords(edl).flatMap(({ word }) => (within.has(word.id) ? [word] : []));
}

/** Which of the fixed changes make sense for an idea. */
export function possibleChanges(group: Group, images: readonly { id: string }[]) {
  const scene = sceneOf(group);
  if (!scene) return null;
  const slot = scene.elements.find(isSwappable);
  const shown = slot ? assetIdsOf(slot) : [];
  return {
    corner: scene.layout !== "corner" && fitsCorner(scene),
    speakerOnly: scene.layout !== "speaker" || scene.elements.length > 0,
    images: slot ? images.filter(({ id }) => !shown.includes(id)) : [],
  };
}
