import { applyPatch, compileInitialEdl, type EdlV1, generatedPlans } from "@reelchemy/edl";
import { expect, it } from "vitest";
import { DURATION_MS, idsOf, words } from "../../../tests/fixtures/invoices.ts";
import { countFilms, playsFilms } from "../src/lib/films";

const analysis = { sourceDurationMs: DURATION_MS, silences: [] };
const assetId = "7e0c8f0e-8d5a-4a55-9a3b-0f3a3d9a7c11";

it("knows the browsers that lose the transparency", () => {
  expect(["Apple Computer, Inc.", "Google Inc.", ""].map((vendor) => playsFilms({ vendor }))).toEqual([false, true, true]);
  // On the server nobody knows yet.
  expect(playsFilms(undefined)).toBe(true);
});

it("counts only the films that fit", () => {
  const [firstWordId, ...more] = idsOf(1);
  const element = { kind: "generated" as const, version: 1 as const, assetId, wordIds: [firstWordId!], timing: "", instead: { kind: "paper_stack" as const, version: 1 as const } };
  const made = applyPatch(compileInitialEdl(words, analysis), { summary: "x", operations: [{ op: "add_scene", scene: {
    firstWordId: firstWordId!, lastWordId: more.at(-1)!, purpose: "Draw it", layout: "split", framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null, elements: [element],
  } }] }, analysis, "r", { assetIds: [assetId] });
  if (!made.ok) throw new Error(made.error.message);
  const withTiming = (timing: string): EdlV1 => ({ ...made.edl, scenes: made.edl.scenes!.map((scene) => ({ ...scene, elements: [{ ...element, timing }] })) });
  expect([countFilms(made.edl), countFilms(withTiming(generatedPlans(made.edl)[0]!.timing))]).toEqual([0, 1]);
});
