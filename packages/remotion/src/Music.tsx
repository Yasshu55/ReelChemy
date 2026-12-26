import type { EdlV1 } from "@reelchemy/edl";
import { useMemo } from "react";
import { Html5Audio } from "remotion";
import { planMusic } from "./music-plan.ts";

/**
 * The music of the user under the speech. The file is already longer than any
 * video, because the worker repeats it, so one player is enough and there is
 * no gap where a piece starts again.
 */
export function Music({ edl, url }: { edl: EdlV1; url: string }) {
  const levels = useMemo(() => planMusic(edl), [edl]);
  return <Html5Audio src={url} volume={(frame) => levels[frame] ?? 0} pauseWhenBuffering />;
}
