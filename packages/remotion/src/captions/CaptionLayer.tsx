import type { CaptionPreset, CaptionStyle, EdlV1 } from "@reelchemy/edl";
import { type ComponentType, Fragment, useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { FONT_FAMILY } from "../fonts.ts";
import { BoldPop } from "./BoldPop.tsx";
import { HighlightBox } from "./HighlightBox.tsx";
import { MinimalClean } from "./MinimalClean.tsx";
import {
  type CaptionPage,
  type CaptionWordProps,
  getCaptionPages,
  pageAt,
} from "./pages.ts";
import { Signature } from "./Signature.tsx";

const PRESETS: Record<CaptionPreset, ComponentType<CaptionWordProps>> = {
  "bold-pop": BoldPop,
  "highlight-box": HighlightBox,
  "minimal-clean": MinimalClean,
  signature: Signature,
};

/** One page at one frame. Everything it shows follows from its props. */
export function Caption({
  page,
  frame,
  style,
}: {
  page: CaptionPage;
  frame: number;
  style: CaptionStyle;
}) {
  const Word = PRESETS[style.preset];
  const activeIndex = page.words.findLastIndex((w) => w.startFrame <= frame);
  return (
    <div
      dir="auto"
      style={{
        position: "absolute",
        top: `${style.positionY}%`,
        left: "6%",
        right: "6%",
        transform: "translateY(-50%)",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: style.fontSize,
        // Indian scripts reach further above and below the line than Latin.
        lineHeight: 1.4,
        textTransform: style.uppercase ? "uppercase" : "none",
        overflowWrap: "anywhere",
      }}
    >
      {page.words.map((word, index) => (
        <Fragment key={word.id}>
          {index > 0 && " "}
          <span style={{ fontSize: word.emphasis === "hook" ? "1.25em" : "1em" }}>
            <Word
              word={word}
              active={index === activeIndex}
              age={frame - word.startFrame}
              textColor={style.textColor}
              highlightColor={style.highlightColor}
            />
          </span>
        </Fragment>
      ))}
    </div>
  );
}

export function CaptionLayer({ edl }: { edl: EdlV1 }) {
  const frame = useCurrentFrame();
  const pages = useMemo(() => getCaptionPages(edl), [edl]);
  const page = pageAt(pages, frame);
  return page ? (
    <Caption page={page} frame={frame} style={edl.captionStyle} />
  ) : null;
}
