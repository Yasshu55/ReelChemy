// Draws the preview of a style folder with the real composition, from the test
// clip whose speaker is drawn. Run it after a change of style.json:
//   pnpm styles:preview studio-cards
// With --giant it shows giant words behind the head instead of a graphic:
//   pnpm styles:preview kinetic-noir --giant
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { applyPatch, compileInitialEdl, FPS, giantStretches, sceneStatus, StyleSchema } from "@reelchemy/edl";
import { openBrowser, renderStill, selectComposition } from "@remotion/renderer";
import { DURATION_MS, ingestInvoices, words } from "../../../tests/fixtures/invoices.ts";
import { mediaTools as tools } from "../../../tests/fixtures/media.ts";
import { findRenderBrowser, makeBundle } from "../../../tests/fixtures/render-browser.ts";
import { cutOut } from "../src/cutout/index.ts";
import { findPeople } from "../src/faces/index.ts";
import { BUNDLE_DIRECTORY } from "../src/render.ts";

const folders = path.resolve(import.meta.dirname, "../../../styles");
const isGiant = process.argv.includes("--giant");
const names = process.argv.slice(2).filter((name) => name !== "--giant");
if (names.length === 0) throw new Error("Name a style, for example: pnpm styles:preview studio-cards");

const [{ analysis, master }] = await Promise.all([ingestInvoices(), makeBundle()]);
const work = await mkdtemp(path.join(os.tmpdir(), "style-preview-"));
let outlines: Buffer = Buffer.alloc(0);
const server = createServer(({ url: address }, response) => {
  const file = address === "/cutout.mp4" ? outlines : master;
  response.writeHead(200, { "content-type": "video/mp4", "content-length": file.length, "access-control-allow-origin": "*" });
  response.end(file);
});
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const url = `${origin}/master.mp4`;
const browserExecutable = findRenderBrowser().RENDER_BROWSER_PATH;
if (!browserExecutable) throw new Error("There is no browser to draw with. Run: pnpm exec playwright install chromium");
/** Who is in the clip, for words behind them. */
const { signal } = new AbortController();
const clip = { masterFile: path.join(work, "master.mp4"), picture: { width: 1_080, height: 1_920 } };
await writeFile(clip.masterFile, master);
const people = isGiant ? { picture: clip.picture, shots: await findPeople(tools, { ...clip, frames: Math.floor((DURATION_MS * FPS) / 1_000) }, DURATION_MS, { signal }) } : {};
const browser = await openBrowser("chrome", { browserExecutable, chromeMode: "headless-shell" });
try {
  for (const name of names) {
    const style = StyleSchema.parse(JSON.parse(await readFile(path.join(folders, name, "style.json"), "utf8")));
    const first = compileInitialEdl(words, analysis, "tight", { style, ...people });
    /** The words of a phrase, the last time it is said. */
    const idsOf = (phrase: string) => {
      const said = phrase.split(" ");
      const at = words.findLastIndex((_, index) => said.every((text, step) => words[index + step]?.text === text));
      return words.slice(at, at + said.length).map(({ id }) => id);
    };
    const facts = [idsOf("forty")[0]!, idsOf("ten")[0]!].map((id) => `fact_${id}`);
    const giant = {
      firstWordId: idsOf("I got")[0]!, lastWordId: idsOf("evenings back.")[1]!, purpose: "preview", layout: "speaker" as const,
      framing: { move: "hold" as const, wordId: null }, heading: null, reveals: [], returnsTo: null,
      elements: [{ kind: "giant" as const, version: 1 as const, wordIds: [idsOf("evenings back.")[0]!] }],
    };
    const patched = applyPatch(
      first,
      {
        summary: "preview",
        operations: [
          { op: "set_word_emphasis", wordIds: idsOf("ten minutes."), emphasis: "accent" },
          {
            op: "add_scene",
            scene: isGiant ? giant : {
              firstWordId: idsOf("it took me")[0],
              lastWordId: idsOf("ten minutes.")[1],
              purpose: "preview",
              layout: "split",
              framing: { move: "hold", wordId: null },
              heading: "Time per batch",
              elements: [{ kind: "comparison", version: 1, factIds: facts, result: null }],
              reveals: [],
              returnsTo: null,
            },
          },
        ],
      },
      analysis,
      "preview",
    );
    if (!patched.ok) throw new Error(patched.error.message);
    const { edl } = patched;
    const [scene] = sceneStatus(edl).values();
    if (!scene?.active) throw new Error("The scene of the preview is gone.");
    const cutout = isGiant ? await cutOut(tools, clip, { stretches: giantStretches(edl), views: edl.views ?? [] }, work, { signal }) : null;
    if (cutout) outlines = await readFile(cutout.file);
    const shared = {
      serveUrl: BUNDLE_DIRECTORY,
      inputProps: { edl, videoUrl: url, audioUrl: url, assets: {}, cutouts: cutout ? [{ url: `${origin}/cutout.mp4`, parts: cutout.parts }] : [] },
      browserExecutable,
      chromeMode: "headless-shell" as const,
      puppeteerInstance: browser,
      logLevel: "error" as const,
    };
    const composition = await selectComposition({ ...shared, id: "TalkingHead" });
    await renderStill({ ...shared, composition, frame: scene.endFrame - 9, output: path.join(folders, name, "preview.jpg"), imageFormat: "jpeg", jpegQuality: 82, scale: 1 / 3 });
    console.log(`styles/${name}/preview.jpg`);
  }
} finally {
  await browser.close({ silent: true });
  server.closeAllConnections();
  server.close();
  await rm(work, { recursive: true, force: true });
}
