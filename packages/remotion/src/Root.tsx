import { compileInitialEdl } from "@reelchemy/edl";
import { type CalculateMetadataFunction, Composition } from "remotion";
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

export function Root() {
  return (
    <Composition
      id="TalkingHead"
      component={TalkingHeadComp}
      defaultProps={defaultProps}
      calculateMetadata={calculateMetadata}
    />
  );
}
