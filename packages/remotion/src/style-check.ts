import { FORMATS, INITIAL_PLACE, STYLE_LAYOUTS, type Style, VIDEO_FORMATS } from "@reelchemy/edl";
import { type Box, speakerFills, stageOf } from "./scenes/stage.ts";
import { contrast, groundsOf, themeOfTiles } from "./theme.ts";

const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
const inside = (a: Box, width: number, height: number) => a.x >= 0 && a.y >= 0 && a.x + a.width <= width && a.y + a.height <= height;
/** Smaller than this, a face or a graphic says nothing on a phone. */
const LEAST = { speaker: 0.18, graphic: 0.3 };

/**
 * What would look wrong in every video of a style: text that cannot be read,
 * and layouts in which things lie on each other. One line for each problem.
 */
export function findStyleProblems(style: Style): string[] {
  const problems: string[] = [];
  const { uses, captions } = style;
  // A sheet can have colors of its own.
  const palettes = [["colors", style], ["graphics.onSheet", themeOfTiles(style)]] as const;
  const said = new Set<string>();
  for (const [where, theme] of palettes) {
    const { ink, muted, accent, shine, bar } = theme.colors;
    const mustRead = (name: string, color: string, on: string, ground: string, least: number) => {
      const found = contrast(color, ground);
      const problem = `${name} on ${on} has a contrast of ${found.toFixed(1)}, and needs ${least}`;
      // Most sheets have the colors of the page, and need no second line.
      if (found < least && !said.has(problem)) problems.push(`${where}: ${problem}`);
      said.add(problem);
    };
    for (const [on, ground] of Object.entries(groundsOf(theme))) {
      mustRead("ink", ink, on, ground, 7);
      mustRead("muted", muted, on, ground, 4.5);
      mustRead("accent", accent, on, ground, 3);
      if (shine) mustRead("shine", shine, on, ground, 3);
      mustRead("bar", bar, on, ground, 3);
    }
    mustRead("white", "#FFFFFF", "accent", accent, 3);
  }
  if (uses.graphics.includes("card") && !uses.layouts.includes("speaker")) problems.push("uses: a card needs the layout speaker");
  if (uses.layouts.includes("cover") && !uses.graphics.includes("clip")) problems.push("uses: the layout cover needs clips");

  for (const format of VIDEO_FORMATS) {
    const stage = stageOf(FORMATS[format], style);
    if (uses.graphics.includes("giant") && !speakerFills(stage)) problems.push(`uses: giant words need a speaker who fills the picture, also in ${format} videos`);
    const { width, height, layouts } = stage;
    const fontSize = captions[format].fontSize ?? INITIAL_PLACE[format].fontSize;
    for (const name of STYLE_LAYOUTS) {
      const { speaker, graphic, panel, caption, isHidden } = layouts[name];
      const say = (text: string) => problems.push(`layouts.${format}.${name}: ${text}`);
      const area = panel ?? graphic;
      if (!inside(area, width, height)) say("the graphic reaches out of the picture");
      const isSeen = !isHidden && !apart(speaker, { x: 0, y: 0, width, height });
      if (isSeen && !inside(speaker, width, height)) say("the speaker reaches out of the picture");
      if (isSeen && speaker.width < LEAST.speaker * width) say("the speaker is too small");
      if (name !== "speaker" && graphic.width < LEAST.graphic * width) say("the graphic is too small");
      // A clip that covers everything has the speaker below the picture.
      if (name !== "speaker" && name !== "cover" && !isHidden && !apart(area, speaker)) say("the graphic lies on the speaker");
      if (!caption) continue;
      const line = { x: 0, width, y: (caption.center / 100) * height - caption.height / 2, height: caption.height };
      if (!inside(line, width, height)) say("the caption reaches out of the picture");
      if (!apart(line, area)) say("the caption lies on the graphic");
      if (!isHidden && !apart(line, speaker)) say("the caption lies on the speaker");
      if (caption.height < fontSize * 1.3) say(`a caption of ${fontSize} pixels needs a height of ${Math.ceil(fontSize * 1.3)}`);
    }
  }
  return problems;
}
