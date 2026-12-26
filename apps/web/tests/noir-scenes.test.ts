import { compileInitialEdl } from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { noirScenes } from "../src/lib/noir-scenes.ts";
import { findStyle } from "../src/styles/index.ts";
import { getShots } from "../../../packages/remotion/src/scenes/stage.ts";
import { TrackingMarks } from "../../../packages/remotion/src/scenes/TrackingMarks.tsx";
import { DURATION_MS, words } from "../../../tests/fixtures/invoices.ts";

it("builds timed scenes without a model and varies marks only between edits and frames", () => {
  const analysis = { sourceDurationMs: DURATION_MS, silences: [] };
  const base = compileInitialEdl(words, analysis, "gentle", { style: findStyle("kinetic-noir") });
  const edit = (id: string) => noirScenes(base, analysis, id);
  const first = edit("first");
  expect(first.scenes?.map((scene) => scene.elements[0]?.kind)).toEqual(expect.arrayContaining(["giant", "phrase"]));
  const marks = (id: string, age: number) => {
    const shots = getShots(edit(id));
    const index = shots.findIndex((shot) => shot.scene);
    return renderToStaticMarkup(TrackingMarks({ shots, index, frame: shots[index]!.startFrame + age }));
  };
  expect(marks("first", 12)).toContain("stroke-dasharray");
  expect(marks("first", 12)).toBe(marks("first", 12));
  expect(marks("second", 12)).not.toBe(marks("first", 12));
  expect(marks("first", 13)).not.toBe(marks("first", 12));
  expect(noirScenes({ ...base, words: [] }, analysis, "empty").scenes ?? []).toEqual([]);
});
