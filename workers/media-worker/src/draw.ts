// Draws one video, in a process of its own that render.ts starts. Remotion and
// its browser then see none of the worker's secrets, and everything they leave
// behind lands in the job's folder, which is deleted.
import { makeCancelSignal, openBrowser, renderMedia, renderStill, selectComposition } from "@remotion/renderer";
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
    musicUrl?: string;
    assets: Record<string, { url: string; width: number; height: number; durationMs?: number; credit?: string }>;
    cutouts: { url: string; parts: CutoutPart[] }[];
  };
  output: string;
  /** Draws only these frames, each into its own file, and no video. */
  stills?: { frame: number; file: string }[];
}

/** The longer side of a still. Enough to read every word on it. */
const STILL_SIDE = 960;

// On a desktop the graphics card draws in little more than half the time. A
// container has none, and there Remotion's own choice is right.
const gl = process.platform === "win32" || process.platform === "darwin" ? ("angle" as const) : null;

const { cancelSignal, cancel } = makeCancelSignal();

async function draw({ bundle, browser, concurrency, props, output, stills }: DrawJob) {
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
  if (stills) {
    const puppeteerInstance = await openBrowser("chrome", { browserExecutable: browser, chromeMode: "headless-shell", chromiumOptions: { gl } });
    const scale = STILL_SIDE / Math.max(composition.width, composition.height);
    try {
      for (const { frame, file } of stills) {
        await renderStill({
          ...shared, puppeteerInstance, cancelSignal, composition, scale, output: file, imageFormat: "jpeg", jpegQuality: 80,
          // Never beyond the end, however the edit was counted.
          frame: Math.min(frame, composition.durationInFrames - 1),
        });
      }
    } finally {
      await puppeteerInstance.close({ silent: true });
    }
    return;
  }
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
