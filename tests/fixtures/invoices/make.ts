/// <reference lib="dom" />
// Makes clip.mp4 and invoice.png again. Needs an FFmpeg with the flite voices
// and the browser that Playwright installed. Nothing leaves this machine:
//   node tests/fixtures/invoices/make.ts
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "@playwright/test";
import { withJobDirectory } from "../../../workers/media-worker/src/process.ts";
import { clipFile, DURATION_MS, imageFile, phrases } from "../invoices.ts";
import { mediaTools } from "../media.ts";
import { findRenderBrowser } from "../render-browser.ts";
import { type DrawRoom, type DrawSpeaker, speakerScript } from "./speaker.ts";

const RATE = 16_000;
const HOP = 80;
const FPS = 30;
const [WIDTH, HEIGHT] = [720, 1_280];

const loudness = (samples: Float32Array, from: number, to: number) => {
  let sum = 0;
  for (let i = from; i < to; i += 1) sum += (samples[i] ?? 0) ** 2;
  return Math.sqrt(sum / (to - from));
};

/** One phrase, without the silence around it. */
function speak(text: string, directory: string): Float32Array {
  writeFileSync(path.join(directory, "phrase.txt"), text);
  const bytes = execFileSync(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", "-f", "lavfi", "-i", "flite=voice=rms:textfile=phrase.txt", "-ar", String(RATE), "-ac", "1", "-f", "f32le", "-"],
    { cwd: directory, windowsHide: true },
  );
  const samples = new Float32Array(new Uint8Array(bytes).buffer);
  const hops = Math.floor(samples.length / HOP);
  const heard = Array.from({ length: hops }, (_, i) => loudness(samples, i * HOP, (i + 1) * HOP) > 10 ** (-42 / 20));
  return samples.slice(heard.indexOf(true) * HOP, (heard.lastIndexOf(true) + 1) * HOP);
}

/** The voice in a quiet room. The noise is the same every time. */
function makeSound(directory: string): Float32Array {
  let seed = 7;
  const sound = Float32Array.from({ length: (DURATION_MS * RATE) / 1_000 }, () => {
    seed = (seed * 48_271) % 2_147_483_647;
    return (seed / 2_147_483_647 - 0.5) * 0.004;
  });
  for (const { text, startMs } of phrases) {
    speak(text, directory).forEach((sample, i) => (sound[(startMs * RATE) / 1_000 + i]! += sample));
  }
  return sound;
}

/** Shapes only: no name, number, amount or address, real or invented. */
const INVOICE = `<!doctype html><style>
  * { box-sizing: border-box; margin: 0 }
  body { width: 900px; height: 1200px; padding: 84px 78px; background: #FCFAF5; color: #1D1C1A; font: 700 30px Arial, sans-serif }
  h1 { font-size: 82px; letter-spacing: -2px; margin-bottom: 54px }
  i { display: block; height: 20px; border-radius: 3px; background: #1D1C1A }
  .row { display: flex; justify-content: space-between; align-items: center; padding: 27px 0; border-bottom: 3px solid #DAD4C8 }
  .row i { background: #BDB6A9; height: 16px }
  .two { display: flex; justify-content: space-between; margin-bottom: 60px } .two i { margin-bottom: 16px }
</style><h1>INVOICE</h1>
<div class="two"><div><i style="width:300px"></i><i style="width:240px"></i><i style="width:190px"></i></div>
<div><i style="width:170px"></i><i style="width:130px"></i></div></div>
<div class="row"><span>Item</span><span>Amount</span></div>
${[330, 260, 390, 210, 300].map((width) => `<div class="row"><i style="width:${width}px"></i><i style="width:96px"></i></div>`).join("")}
<div class="row" style="border:0;padding-top:52px"><span>Total</span><i style="width:180px;height:42px;background:#1D1C1A"></i></div>`;

const { RENDER_BROWSER_PATH: executablePath } = findRenderBrowser();
const browser = await chromium.launch(executablePath ? { executablePath } : {});
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 1_200 } });
  await page.setContent(INVOICE);
  await page.screenshot({ path: imageFile });

  await page.setContent(`<canvas width="${WIDTH}" height="${HEIGHT}"></canvas>`.repeat(2));
  await page.addScriptTag({ content: speakerScript });
  await page.evaluate(() => {
    const { drawRoom } = window as unknown as { drawRoom: DrawRoom };
    drawRoom(document.querySelectorAll("canvas")[1]!);
  });
  await withJobDirectory(async (directory) => {
    const sound = makeSound(directory);
    const wav = path.join(directory, "voice.f32");
    await writeFile(wav, new Uint8Array(sound.buffer));
    await rm(clipFile, { force: true });
    const encoder = spawn(
      mediaTools.FFMPEG_PATH,
      [
        ...["-v", "error", "-y", "-f", "image2pipe", "-framerate", String(FPS), "-c:v", "mjpeg", "-i", "-"],
        ...["-f", "f32le", "-ar", String(RATE), "-ac", "1", "-i", wav],
        ...["-c:v", "libx264", "-preset", "slow", "-crf", "26", "-pix_fmt", "yuv420p"],
        ...["-c:a", "aac", "-ar", "48000", "-b:a", "96k", "-map_metadata", "-1", "-movflags", "+faststart", clipFile],
      ],
      { stdio: ["pipe", "inherit", "inherit"], windowsHide: true },
    );
    let mouth = 0;
    let energy = 0;
    const frames = (DURATION_MS * FPS) / 1_000;
    for (let frame = 0; frame < frames; frame += 1) {
      const at = Math.round((frame * RATE) / FPS);
      const loud = Math.min(1, loudness(sound, at, at + 640) * 6);
      mouth += (loud - mouth) * 0.6;
      energy += ((loud > 0.1 ? 1 : 0) - energy) * 0.08;
      const jpeg = await page.evaluate(
        ({ ms, mouth, energy }) => {
          const [canvas, room] = document.querySelectorAll("canvas");
          const { drawSpeaker } = window as unknown as { drawSpeaker: DrawSpeaker };
          drawSpeaker(canvas!, room!, ms, mouth, energy);
          return canvas!.toDataURL("image/jpeg", 0.95).split(",")[1]!;
        },
        { ms: (frame * 1_000) / FPS, mouth, energy },
      );
      if (!encoder.stdin.write(Buffer.from(jpeg, "base64"))) await once(encoder.stdin, "drain");
    }
    encoder.stdin.end();
    const [code] = (await once(encoder, "exit")) as [number];
    if (code !== 0) throw new Error(`FFmpeg ended with ${code}`);
  });
} finally {
  await browser.close();
}
console.log(`Created ${clipFile} and ${imageFile}`);
