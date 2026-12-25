import type { CaptionPreset, CaptionStyle, EdlV1 } from "@reelchemy/edl";
import { type ComponentType, Fragment, useMemo } from "react";
import { useCurrentFrame } from "remotion";
import { FONT_FAMILY } from "../fonts.ts";
import type { Shots, Stage } from "../scenes/stage.ts";
import { textColors } from "../theme.ts";
import { planLines, stressSize, underlineWidth } from "../typeset.ts";
import { BoldPop } from "./BoldPop.tsx";
import { HighlightBox } from "./HighlightBox.tsx";
import { MinimalClean } from "./MinimalClean.tsx";
import {
  type CaptionPage,
  type CaptionWordProps,
  getCaptionPages,
  pageAt,
} from "./pages.ts";
import { placeCaption, type Placement, spaceFor, speakerPlacement } from "./placement.ts";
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
  stage,
  placement = speakerPlacement(style, stage),
}: {
  page: CaptionPage;
  frame: number;
  style: CaptionStyle;
  stage: Stage;
  placement?: Placement;
}) {
  const Word = PRESETS[style.preset];
  const isSignature = style.preset === "signature";
  const { surface } = placement;
  const activeIndex = page.words.findLastIndex((w) => w.startFrame <= frame);
  // The outline of Bold Pop reads on paper as it is.
  const colors = textColors(style, style.preset === "bold-pop" ? "footage" : surface, stage.theme);
  const lines = isSignature
    ? planLines(page.words, spaceFor(style, stage, placement), (index) => page.tied?.[index] ?? false)
    : null;
  const { blockRadius } = stage.theme.captions;
  const corners = (before: boolean, after: boolean) => [before, after, after, before].map((isJoined) => (isJoined ? "0" : `${blockRadius}em`)).join(" ");
  /** Words of one focus on one line share a block, so only its ends are round. */
  const joins = (index: number) =>
    index !== lines?.secondLineAt && [index - 1, index].every((at) => page.words[at] && page.words[at].emphasis !== "none");
  const underline = lines && underlineWidth(page.words, lines);
  return (
    <div
      dir="auto"
      style={{
        position: "absolute",
        top: `${placement.center}%`,
        left: `${placement.left}%`,
        right: `${placement.right}%`,
        transform: "translateY(-50%)",
        textAlign: "center",
        fontFamily: FONT_FAMILY,
        fontSize: style.fontSize * (lines?.scale ?? 1),
        // Indian scripts reach further above and below the line than Latin.
        lineHeight: lines ? 1 : 1.4,
        textTransform: style.uppercase ? "uppercase" : "none",
        ...(lines ? { whiteSpace: "nowrap" } : { overflowWrap: "anywhere" }),
      }}
    >
      {page.words.map((word, index) => (
        <Fragment key={word.id}>
          {index > 0 && " "}
          {index === lines?.secondLineAt && <br />}
          <span style={{ fontSize: `${stressSize(word, isSignature ? stage.theme.captions.focus : undefined)}em` }}>
            <Word
              word={word}
              active={index === activeIndex}
              age={frame - word.startFrame}
              textColor={colors.text}
              highlightColor={colors.focus}
              surface={surface}
              theme={stage.theme}
              {...(blockRadius > 0 ? { blockRadius: corners(joins(index), joins(index + 1)) } : {})}
              {...(index === page.words.length - 1 ? { underline } : {})}
            />
          </span>
        </Fragment>
      ))}
    </div>
  );
}

export function CaptionLayer({ edl, shots }: { edl: EdlV1; shots: Shots }) {
  const frame = useCurrentFrame();
  const pages = useMemo(() => getCaptionPages(edl), [edl]);
  const page = pageAt(pages, frame);
  if (!page) return null;
  const placement = placeCaption(shots, frame, edl.captionStyle, page.endFrame - 1);
  return <Caption page={page} frame={frame} style={edl.captionStyle} stage={shots.stage} placement={placement} />;
}
