// What a model could answer for a reference video, and what the worker says.
import type { ReferenceMeasures } from "../../packages/edl/src/index.ts";
import type { ShownFrame } from "../../packages/editorial/src/index.ts";

export const measures: ReferenceMeasures = {
  durationMs: 24_000, picture: { width: 1_080, height: 1_920 }, shots: 8, shotLength: { shortest: 1.2, median: 2.8, longest: 6.1 }, cutsPerMinute: 17.5,
  speakerAlone: 0.4, wordsPerMinute: 170, captions: { seen: 0.8, wordsPerLine: 2.9, mostWordsPerLine: 4, lines: 1, center: 63.4, letterHeight: 2.1 },
};
export const frames: ShownFrame[] = Array.from({ length: 8 }, (_, index) => ({ ms: 1_000 + index * 3_000, shot: index + 1, hasCaption: index % 2 === 0, said: `words ${index + 1}` }));

export const styleAnswer = () => ({
  name: "Night Ledger",
  description: "Dark page, one green accent, quick cuts.",
  style: {
    colors: { paper: "#101418", grid: "#1B2128", sheet: "#1B2128", ink: "#FFFFFF", muted: "#B9C2CC", accent: "#1E9E5A", bar: "#8FA0B0" },
    background: { pattern: "plain" },
    captions: { highlightColor: "#1E9E5A" },
    graphics: {},
    uses: { layouts: ["speaker", "split", "graphic"], graphics: ["takeaway", "comparison", "figure", "list", "evidence", "asset"], scenesPerMinute: 6 },
  } as Record<string, unknown>,
  look: "Calm and dark. Numbers glow.",
  rules: ["Open on the speaker.", "Show every number as it is said.", "Cut on the beat of the sentence."],
  never: ["Two graphics at once."],
  beats: [{ from: 1, to: 2, said: "a cost is named", shown: "the number counts up" }, { from: 4, to: 4, said: "the turn", shown: "the speaker alone" }],
  stills: [2, 4, 6, 8],
});
