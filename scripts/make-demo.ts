// Makes the raw and edited clips of the home page from the invoice clip, with
// the real ingest, edit and export code. The speaker is drawn and the voice is
// synthetic, so nobody's consent is needed. Only needed to change the demo:
//   node scripts/make-demo.ts
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { applyPatch, compileInitialEdl } from "../packages/edl/src/index.ts";
import { buildAudioTrack } from "../packages/remotion/src/audio-track.ts";
import { operations } from "../tests/fixtures/invoice-edit.ts";
import { clipFile, ingestInvoices, words } from "../tests/fixtures/invoices.ts";
import { ffmpeg } from "../tests/fixtures/media.ts";
import { findRenderBrowser, makeBundle } from "../tests/fixtures/render-browser.ts";
import type { DrawJob } from "../workers/media-worker/src/draw.ts";
import { BUNDLE_DIRECTORY } from "../workers/media-worker/src/render.ts";

/** The accent of the website, see apps/web/src/app/globals.css. */
const ACCENT = "#D81B60";
const root = path.resolve(import.meta.dirname, "..");
const target = path.join(root, "apps/web/public/demo");

/** Small enough for a home page, and ready to play before it is all there. */
async function shrink(from: string, name: string, posterAt: string) {
  const to = path.join(target, `${name}.mp4`);
  await ffmpeg([
    "-i", from, "-vf", "scale=540:960:flags=lanczos", "-c:v", "libx264", "-preset", "veryslow", "-crf", "25",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k", "-map_metadata", "-1", "-movflags", "+faststart", to,
  ]);
  await ffmpeg(["-ss", posterAt, "-i", to, "-frames:v", "1", "-q:v", "4", path.join(target, `${name}.jpg`)]);
}

const directory = await mkdtemp(path.join(os.tmpdir(), "reelchemy-demo-"));
try {
  const [{ analysis, master, audio }] = await Promise.all([ingestInvoices(), makeBundle(), mkdir(target, { recursive: true })]);
  const patched = applyPatch(
    compileInitialEdl(words, analysis),
    { summary: "demo", operations: [...operations, { op: "update_caption_style", patch: { highlightColor: ACCENT } }] },
    analysis,
    "demo",
  );
  if (!patched.ok) throw new Error(patched.error.message);
  const { edl } = patched;

  // Remotion reads only http addresses.
  const files: Record<string, { type: string; body: Uint8Array }> = {
    "/master.mp4": { type: "video/mp4", body: master },
    "/track.wav": { type: "audio/wav", body: buildAudioTrack(audio, edl.keepSegments) },
  };
  const server = createServer(({ url = "" }, response) => {
    const file = files[url];
    response.writeHead(file ? 200 : 404, file && { "content-type": file.type, "content-length": file.body.length, "access-control-allow-origin": "*" });
    response.end(file?.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const output = path.join(directory, "edited.mp4");
  const job: DrawJob = {
    bundle: BUNDLE_DIRECTORY,
    browser: findRenderBrowser().RENDER_BROWSER_PATH ?? null,
    concurrency: null,
    props: { edl, videoUrl: `${origin}/master.mp4`, audioUrl: `${origin}/track.wav`, assets: {}, cutouts: [] },
    output,
  };
  const child = fork(path.join(root, "workers/media-worker/src/draw.ts"), { stdio: ["ignore", "inherit", "inherit", "ipc"] });
  child.send(job);
  const [code] = (await once(child, "exit")) as [number | null];
  server.closeAllConnections();
  server.close();
  if (code !== 0) throw new Error("The edited clip could not be drawn.");

  await shrink(clipFile, "raw", "1");
  await shrink(output, "edited", "8.6");
} finally {
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
}
