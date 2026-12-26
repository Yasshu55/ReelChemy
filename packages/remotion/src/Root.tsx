import { compileInitialEdl, FPS } from "@reelchemy/edl";
import { type CalculateMetadataFunction, Composition } from "remotion";
import { TAIL_FRAMES } from "./graphic/contract.ts";
import type { GraphicPageProps } from "./graphic/contract.ts";
import { GraphicPage } from "./graphic/GraphicPage.tsx";
import { SAMPLE_RATE } from "./splice.ts";
import {
  getVideoMetadata,
  TalkingHeadComp,
  type TalkingHeadProps,
} from "./TalkingHeadComp.tsx";

/** Placeholders. The export passes real props, and fails without URLs. */
const defaultProps: TalkingHeadProps = {
  edl: compileInitialEdl([], { sourceDurationMs: 1_000, silences: [] }),
  videoUrl: "",
  audioUrl: "",
};

export const calculateMetadata: CalculateMetadataFunction<TalkingHeadProps> = ({
  props,
}) => ({
  ...getVideoMetadata(props.edl),
  defaultCodec: "h264",
  defaultSampleRate: SAMPLE_RATE,
});

const noGraphic: GraphicPageProps = {
  page: "",
  background: null,
  graphic: {
    width: 2, height: 2, durationInFrames: 1, words: [],
    colors: { background: "", text: "", muted: "", accent: "", line: "", card: "", second: "" },
    fonts: { main: "", hand: "", narrow: "" },
  },
};
/** Drawings by a model, each made into a film of its own (SPEC.md §7.10). */
const graphicMetadata: CalculateMetadataFunction<GraphicPageProps> = ({ props: { graphic } }) => ({
  width: graphic.width, height: graphic.height, fps: FPS, durationInFrames: graphic.durationInFrames + TAIL_FRAMES,
});

export function Root() {
  return (
    <>
      <Composition
        id="TalkingHead"
        component={TalkingHeadComp}
        defaultProps={defaultProps}
        calculateMetadata={calculateMetadata}
      />
      <Composition id="Graphic" component={GraphicPage} defaultProps={noGraphic} calculateMetadata={graphicMetadata} />
    </>
  );
}
