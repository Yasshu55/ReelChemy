// The invoice short, edited by hand: what a good proposal would contain. Used
// to look at the graphics and to compare the preview with the export.
import type { EdlOperation } from "../../packages/edl/src/index.ts";
import { decisions, idsOf } from "./invoices.ts";

const first = (phrase: number) => idsOf(phrase)[0]!;
const last = (phrase: number) => idsOf(phrase).at(-1)!;
const figure = (wordIds: readonly string[]) => `fact_${wordIds[0]}`;
const { before, after, saved } = decisions.facts;

/** In order: the cut, the lettering, then the scenes of the storyboard. */
export const operations: EdlOperation[] = [
  { op: "toggle_words_deleted", wordIds: decisions.remove, deleted: true },
  // The saved time is spoken as "thirty minutes saved."
  { op: "set_word_emphasis", wordIds: decisions.focus.flat(), emphasis: "accent" },
  { op: "set_word_emphasis", wordIds: [idsOf(0)[0]!], emphasis: "none" },
  { op: "set_word_lettering", wordIds: [...decisions.script.flat(), last(5)], lettering: "script" },
  {
    op: "add_scene",
    scene: {
      firstWordId: first(0), lastWordId: last(0), purpose: "Open on the person and what it cost them",
      layout: "speaker", framing: { move: "push_in", wordId: idsOf(0)[3]! }, heading: null, elements: [], reveals: [], returnsTo: null,
    },
  },
  {
    op: "add_scene",
    scene: {
      firstWordId: first(1), lastWordId: last(1), purpose: "Show the pile of paperwork",
      layout: "split", framing: { move: "hold", wordId: null }, heading: null,
      elements: [{ kind: "paper_stack", version: 1 }],
      reveals: [{ element: 0, part: 0, wordId: first(1), sound: "thud" }], returnsTo: null,
    },
  },
  {
    op: "add_scene",
    scene: {
      firstWordId: first(3), lastWordId: last(5), purpose: "Make the saving visible",
      layout: "graphic", framing: { move: "hold", wordId: null }, heading: "Time per batch",
      elements: [
        { kind: "comparison", version: 1, factIds: [figure(before.wordIds), figure(after.wordIds)], result: { operation: "difference", factId: figure(saved.wordIds) } },
        { kind: "takeaway", version: 1, wordIds: [last(5)] },
      ],
      reveals: [
        { element: 0, part: 0, wordId: before.wordIds[0]!, sound: null },
        { element: 0, part: 1, wordId: after.wordIds[0]!, sound: "pop" },
        { element: 0, part: 2, wordId: saved.wordIds[0]!, sound: "ding" },
      ],
      returnsTo: null,
    },
  },
  {
    op: "add_scene",
    scene: {
      firstWordId: first(6), lastWordId: last(6), purpose: "Come back to the person for the payoff",
      layout: "speaker", framing: { move: "punch_in", wordId: idsOf(6)[3]! }, heading: null, elements: [], reveals: [], returnsTo: null,
    },
  },
];
