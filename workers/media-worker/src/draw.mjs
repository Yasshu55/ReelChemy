// Draws one video, in a process of its own that render.mjs starts. Remotion and
// its browser then see none of the worker's secrets, and everything they leave
// behind lands in the job's folder, which is deleted.
import { makeCancelSignal, renderMedia, selectComposition } from "@remotion/renderer";

/**
 * @typedef {object} DrawJob
 * @property {string} bundle folder made by scripts/bundle.mjs
 * @property {string | null} browser
 * @property {number | null} concurrency
 * @property {{ edl: import("@reelchemy/edl").EdlV1, videoUrl: string, audioUrl: string }} props
 * @property {string} output
 */

const { cancelSignal, cancel } = makeCancelSignal();

/** @param {DrawJob} job */
async function draw({ bundle, browser, concurrency, props, output }) {
  const shared = {
    serveUrl: bundle,
    inputProps: props,
    browserExecutable: browser,
    chromeMode: /** @type {const} */ ("headless-shell"),
    logLevel: /** @type {const} */ ("error"),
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
  draw(/** @type {DrawJob} */ (job)).then(
    () => process.exit(stopped ? 1 : 0),
    () => process.exit(1),
  );
});
