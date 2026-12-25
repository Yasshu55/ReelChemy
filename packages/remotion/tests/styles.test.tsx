// The style folders: every one in the repository is good, and a folder alone
// adds, changes or removes a style.
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { renderToStaticMarkup as draw } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyPatch, compileInitialEdl, type EdlV1, type Style, StyleSchema } from "@reelchemy/edl";
import { Graphics } from "../src/scenes/SceneLayer.tsx";
import { cameraAt, getShots, panelAt, stageOf } from "../src/scenes/stage.ts";
import { findStyleProblems } from "../src/style-check.ts";
import { LISTS, readStyles, STYLE_FOLDERS, writeLists } from "../../../scripts/styles.ts";
import { operations } from "../../../tests/fixtures/invoice-edit.ts";
import { DURATION_MS, words } from "../../../tests/fixtures/invoices.ts";

const { styles, problems } = await readStyles();
const analysis = { sourceDurationMs: DURATION_MS, silences: [] };
let folder = "";
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-styles-"));
  await cp(STYLE_FOLDERS, folder, { recursive: true });
});
afterAll(() => rm(folder, { recursive: true, force: true }));

/** The edit of the invoice clip in a style. */
function edited(style: Style | undefined, format: "vertical" | "horizontal" = "vertical"): EdlV1 {
  const result = applyPatch(compileInitialEdl(words, analysis, "tight", { style, format }), { summary: "x", operations }, analysis, "r");
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
}
const paperAt = (edl: EdlV1, frame: number) => draw(<Graphics shots={getShots(edl)} edl={edl} on="paper" frame={frame} />);

describe("the folders", () => {
  it("have no problems, and the app has them all", async () => {
    expect(problems).toEqual([]);
    expect(styles[0]!.style.id).toBe("paper");
    for (const [file, text] of Object.entries(writeLists(styles))) {
      // If this fails, run: pnpm styles:check
      expect((await readFile(path.join(LISTS, file), "utf8")).replaceAll("\r\n", "\n"), file).toBe(text);
    }
  });

  it("add, change and remove a style without any code", async () => {
    const copy = path.join(folder, "night-desk");
    await cp(path.join(folder, "studio-cards"), copy, { recursive: true });
    const settings = JSON.parse(await readFile(path.join(copy, "style.json"), "utf8")) as Record<string, object>;
    const save = (changes: object) => writeFile(path.join(copy, "style.json"), JSON.stringify({ ...settings, ...changes }));
    await save({ id: "night-desk", name: "Night Desk", colors: { ...settings.colors, paper: "#EEF1FF" } });
    const added = await readStyles(folder);
    expect(added.problems).toEqual([]);
    expect(added.styles.map(({ style }) => style.name)).toEqual(["Paper", "Bold Editorial", "Clean Explainer", "Golden Documentary", "Kinetic Noir", "Night Desk", "Studio Cards"]);
    const night = added.styles.find(({ style }) => style.id === "night-desk")!.style;
    const { startFrame } = getShots(edited(night)).find(({ layout }) => layout !== "speaker")!;
    expect(paperAt(edited(night), startFrame + 20)).toContain("#EEF1FF");
    expect(paperAt(edited(night), startFrame + 20)).not.toBe(paperAt(edited(added.styles.find(({ style }) => style.id === "studio-cards")!.style), startFrame + 20));

    await save({ id: "other", name: "Paper" });
    expect((await readStyles(folder)).problems).toEqual([
      'styles/night-desk: style.json: the id is "other", but the folder is "night-desk"',
      "styles/paper: another style has this name",
    ]);
    await writeFile(path.join(copy, "style.json"), "{");
    await rm(path.join(copy, "STYLE.md"));
    expect((await readStyles(folder)).problems).toEqual(["styles/night-desk: style.json is not valid JSON", "styles/night-desk: STYLE.md is missing or empty"]);
    await rm(copy, { recursive: true });
    expect((await readStyles(folder)).styles).toEqual(styles);
  });

  it("are refused if text could not be read or things lie on each other", () => {
    const studio = styles.find(({ style }) => style.id === "studio-cards")!.style;
    const pale = StyleSchema.parse({ ...studio, colors: { ...studio.colors, ink: "#CCCCCC" } });
    expect(findStyleProblems(pale)).toContainEqual(expect.stringMatching(/^colors: ink on paper has a contrast of 1\.\d, and needs 7$/));
    const { split, ...others } = studio.layouts.vertical;
    const crowded = StyleSchema.parse({ ...studio, layouts: { ...studio.layouts, vertical: { ...others, split: { ...split, graphic: [6, 5, 94, 60] } } } });
    expect(findStyleProblems(crowded)).toEqual(["layouts.vertical.split: the graphic lies on the speaker", "layouts.vertical.split: the caption lies on the graphic"]);
  });
});

describe("the drawing", () => {
  it("is the same without a style and with Paper", () => {
    const [none, paper] = [edited(undefined), edited(styles[0]!.style)];
    for (const { startFrame, endFrame } of getShots(none)) {
      for (const frame of [startFrame, startFrame + 3, endFrame - 1]) expect(paperAt(paper, frame)).toBe(paperAt(none, frame));
    }
  });

  it.each(["vertical", "horizontal"] as const)("of Studio Cards keeps the speaker in a window and the graphic on its card (%s)", (format) => {
    const edl = edited(styles.find(({ style }) => style.id === "studio-cards")!.style, format);
    const shots = getShots(edl);
    const stage = stageOf(edl.meta, edl.style);
    expect(stage).toBe(shots.stage);
    for (const { startFrame, endFrame, layout } of shots) {
      const at = endFrame - 9;
      if (at <= startFrame + 4) continue;
      const { window } = cameraAt(shots, at);
      expect(window.width, layout).toBeLessThan(stage.width);
      const card = panelAt(shots, at);
      expect(card, layout).toEqual(layout === "speaker" || layout === "cover" ? null : { ...stage.layouts[layout].panel, opacity: 1 });
      if (card) expect(card.y + card.height <= window.y || card.x + card.width <= window.x || window.y >= stage.height, layout).toBe(true);
    }
    // The card never jumps from one frame to the next.
    const cards = Array.from({ length: shots.at(-1)!.endFrame }, (_, frame) => panelAt(shots, frame));
    cards.forEach((card, frame) => {
      const next = cards[frame + 1];
      if (card && next) expect(Math.abs(next.height - card.height) / stage.height).toBeLessThan(0.12);
      if (frame + 1 < cards.length && (card === null) !== (next === null)) expect((card ?? next)!.opacity).toBeLessThan(0.15);
    });
  });
});
