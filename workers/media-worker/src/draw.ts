// Draws one video, in a process of its own that render.ts starts. Remotion and
// its browser then see none of the worker's secrets, and everything they leave
// behind lands in the job's folder, which is deleted.
import { makeCancelSignal, renderMedia, selectComposition } from "@remotion/renderer";
import type { CutoutPart, EdlV1 } from "@reelchemy/edl";

export interface DrawJob {
  /** folder made by scripts/bundle.ts */
  bundle: string;
  browser: string | null;
  concurrency: number | null;
  /** The props of TalkingHeadComp. */
  props: {
    edl: EdlV1;
    videoUrl: string;
    audioUrl: string;
    assets: Record<string, { url: string; width: number; height: number; durationMs?: number }>;
    cutouts: { url: string; parts: CutoutPart[] }[];
  };
  output: string;
}

// On a desktop the graphics card draws in little more than half the time. A
// container has none, and there Remotion's own choice is right.
const gl = process.platform === "win32" || process.platform === "darwin" ? ("angle" as const) : null;

const { cancelSignal, cancel } = makeCancelSignal();

async function draw({ bundle, browser, concurrency, props, output }: DrawJob) {
  const shared = {
    serveUrl: bundle,
    inputProps: props,
    browserExecutable: browser,
    chromeMode: "headless-shell" as const,
    chromiumOptions: { gl },
    logLevel: "error" as const,
    // Its messages can hold the edit's text.
    onBrowserLog: () => {},
  };
  const composition = await selectComposition({ ...shared, id: "TalkingHead" });
  await renderMedia({
    ...shared,
    cancelSignal,
    concurrency,
    composition,
    outputLocation: output,
    codec: "h264",
    crf: 18,
    pixelFormat: "yuv420p",
    colorSpace: "bt709",
    imageFormat: "jpeg",
    jpegQuality: 95,
    audioCodec: "aac",
    audioBitrate: "256k",
    sampleRate: 48_000,
    enforceAudioTrack: true,
    onProgress: ({ progress }) => process.send?.(progress),
  });
}

// The worker closes the channel to stop the job, and it closes by itself if the
// worker ends. Remotion then closes its browser.
let stopped = false;
process.once("disconnect", () => {
  stopped = true;
  cancel();
});
process.once("message", (job) => {
  draw(job as DrawJob).then(
    () => process.exit(stopped ? 1 : 0),
    () => process.exit(1),
  );
});
