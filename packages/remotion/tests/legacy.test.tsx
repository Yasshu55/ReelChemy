// An edit exactly as the app saved it before Auto Edit. Whatever is added
// later, it must stay valid and look the same. If a snapshot here changes, the
// videos of existing projects change: fix the code, do not update it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type CaptionPreset, type EdlV1, EdlV1Schema } from "@reelchemy/edl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Caption } from "../src/captions/CaptionLayer.tsx";
import { getCaptionPages, getVideoMetadata, pageAt, stageOf } from "../src/index.ts";

const text = readFileSync(new URL("../../../tests/fixtures/legacy-edl.json", import.meta.url), "utf8");
const saved = JSON.parse(text) as EdlV1;
const pages = getCaptionPages(saved);
const { durationInFrames } = getVideoMetadata(saved);

const draw = (preset: CaptionPreset, frame: number) => {
  const page = pageAt(pages, frame);
  const style = { ...saved.captionStyle, preset };
  return page ? renderToStaticMarkup(<Caption page={page} frame={frame} style={style} stage={stageOf(saved.meta)} />) : "";
};
const startOf = (wordId: string) =>
  pages.flatMap((page) => page.words).find(({ id }) => id === wordId)!.startFrame;

it("opens without gaining, losing or changing a field", () => {
  expect(EdlV1Schema.parse(saved)).toEqual(saved);
});

it("keeps its pages, times and emphasis", () => {
  expect(durationInFrames).toBe(57 + 68 + 51 + 55 + 52);
  expect(
    pages.map(({ startFrame, endFrame, words }) =>
      [startFrame, endFrame, ...words.map((w) => (w.emphasis === "none" ? w.text : `${w.text} (${w.emphasis})`))].join(" "),
    ),
  ).toMatchSnapshot();
});

// Not the enum's options, so a new preset does not count as an old one.
describe.each(["bold-pop", "highlight-box", "minimal-clean"] as const)("%s", (preset) => {
  it("draws the first, an emphasized and the last word the same", () => {
    for (const wordId of ["w_0001", "w_0014", "w_0032"]) {
      expect(draw(preset, startOf(wordId))).toMatchSnapshot(wordId);
    }
  });

  it("draws every frame the same", () => {
    const hash = createHash("sha256");
    for (let frame = 0; frame < durationInFrames; frame += 1) hash.update(`${frame}:${draw(preset, frame)}\n`);
    expect(hash.digest("hex")).toMatchSnapshot();
  });
});
