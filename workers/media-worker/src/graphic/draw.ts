// Draws a film or some stills of a drawing by a model, in a process of its own
// (SPEC.md §7.10). It knows no secret and no signed address, and what it
// leaves behind lies in the folder of the job.
import { makeCancelSignal, openBrowser, renderMedia, renderStill, selectComposition } from "@remotion/renderer";
import { DRAWING_ERROR, type GraphicPageProps } from "@reelchemy/remotion/graphic";

export interface GraphicDrawJob {
  serveUrl: string;
  browser: string | null;
  flags: Record<string, string | boolean>;
  concurrency: number | null;
  props: GraphicPageProps;
  /** Draws these frames, each into its own file, or else the film. */
  stills: { frame: number; file: string }[];
  film: string | null;
}
export type GraphicDrawAnswer = { problem: string | null };

/** For one step of one frame. A drawing that takes longer never ends. */
const FRAME_TIMEOUT_MS = 12_000;
const ENCODER = [
  // Twice as fast, and flat shapes look the same.
  "-cpu-used", "4",
  // The colors and the transparency are two streams, each with key frames of
  // its own choice. Chrome ends with a decode error if it seeks to a key frame
  // that only one of them has, so both get them at the same fixed places.
  "-g", "15", "-keyint_min", "15",
];
const gl = process.platform === "win32" || process.platform === "darwin" ? ("angle" as const) : null;
const { cancelSignal, cancel } = makeCancelSignal();

async function draw({ serveUrl, browser, flags, concurrency, props, stills, film }: GraphicDrawJob) {
  const chromiumOptions = { gl, flags };
  const puppeteerInstance = await openBrowser("chrome", { browserExecutable: browser, chromeMode: "headless-shell", chromiumOptions });
  try {
    const shared = {
      serveUrl, inputProps: props, puppeteerInstance, browserExecutable: browser, chromeMode: "headless-shell" as const, chromiumOptions,
      logLevel: "error" as const, onBrowserLog: () => {}, timeoutInMilliseconds: FRAME_TIMEOUT_MS,
    };
    const composition = await selectComposition({ ...shared, id: "Graphic" });
    for (const { frame, file } of stills) {
      await renderStill({ ...shared, cancelSignal, composition, output: file, imageFormat: "png", frame });
    }
    if (film === null) return;
    await renderMedia({
      ...shared, cancelSignal, concurrency, composition, outputLocation: film,
      // VP8 keeps the transparency that Chrome and FFmpeg both read.
      codec: "vp8", pixelFormat: "yuva420p", imageFormat: "png", crf: 10, muted: true,
      // The frames are encoded in the first of its two steps. The second only copies.
      ffmpegOverride: ({ type, args }) => (type === "pre-stitcher" ? [...args.slice(0, -1), ...ENCODER, ...args.slice(-1)] : args),
    });
  } finally {
    await puppeteerInstance.close({ silent: true });
  }
}

/** Only what the drawing itself said. Other messages can hold paths. */
function problemOf(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  const at = message.indexOf(DRAWING_ERROR);
  if (at >= 0) return message.slice(at + DRAWING_ERROR.length).split("\n")[0]!.slice(0, 300);
  return /timeout|timed out|delayRender/i.test(message) ? "a frame took too long. Is there a loop that never ends?" : "the drawing could not be drawn";
}

let stopped = false;
process.once("disconnect", () => {
  stopped = true;
  cancel();
});
process.once("message", (job) => {
  const end = (problem: string | null) => {
    if (stopped) process.exit(1);
    process.send?.({ problem } satisfies GraphicDrawAnswer, () => process.exit(0));
  };
  draw(job as GraphicDrawJob).then(() => end(null), (error: unknown) => end(problemOf(error)));
});
