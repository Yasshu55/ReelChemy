import type { CaptionStyle, WordToken } from "@reelchemy/edl";
import { Fragment } from "react";
import { backing, lettering } from "../captions/Signature.tsx";
import { DESIGN_FONT } from "../fonts.ts";
import { faceOf } from "../measure.ts";
import { paint, type Surface, textColors } from "../theme.ts";
import { isFocus, isUpper, planLines, stressSize, underlineWidth } from "../typeset.ts";
import { Underline } from "./Drawn.tsx";
import type { ElementProps } from "./element.ts";
import { arrive } from "./stage.ts";

const SIZE = 150;

/** Up to six of the speaker's own words, large. Each appears as it is said. */
export function Takeaway({
  words: spoken,
  style,
  surface,
  box,
  frame,
  endFrame,
  theme,
}: ElementProps & {
  words: readonly (WordToken & { startFrame: number })[];
  style: CaptionStyle;
  surface: Surface;
}) {
  // A phrase that stands alone does not end in a comma.
  const words = spoken.map((word, index) =>
    index === spoken.length - 1 ? { ...word, text: word.text.replace(/(?<=.)[,;:]$/u, "") } : word,
  );
  const colors = textColors(style, surface, theme);
  const space = { fontSize: SIZE, width: box.width * 0.98, height: box.height, uppercase: style.uppercase, focus: theme.captions.focus };
  const lines = planLines(words, space);
  const underline = underlineWidth(words, lines);
  return (
    <div
      style={{
        position: "absolute",
        left: box.x,
        width: box.width,
        top: box.y + box.height / 2,
        transform: "translateY(-50%)",
        textAlign: "center",
        whiteSpace: "nowrap",
        fontFamily: DESIGN_FONT,
        fontSize: SIZE * lines.scale,
        lineHeight: 1,
        textTransform: style.uppercase ? "uppercase" : "none",
      }}
    >
      {words.map((word, index) => {
        const color = isFocus(word) || faceOf(word) === "script" ? colors.focus : colors.text;
        const shown = arrive(frame, word.startFrame, 5, endFrame);
        const isLast = index === words.length - 1;
        return (
          <Fragment key={word.id}>
            {index > 0 && " "}
            {index === lines.secondLineAt && <br />}
            <span style={{ fontSize: `${stressSize(word, space.focus)}em` }}>
              <span
                dir="auto"
                style={{
                  ...lettering(word),
                  position: "relative",
                  color,
                  textShadow: backing(color, surface),
                  ...(isUpper(word, space) ? { textTransform: "uppercase" } : {}),
                  ...(color === colors.focus ? paint(color, theme, surface === "footage") : {}),
                  opacity: shown,
                  transform: `translateY(${(1 - shown) * 0.12}em)`,
                }}
              >
                {word.text}
                {isLast && underline !== null && (
                  <Underline width={underline} drawn={arrive(frame, word.startFrame + 2, 8, endFrame)} color={color} />
                )}
              </span>
            </span>
          </Fragment>
        );
      })}
    </div>
  );
}
