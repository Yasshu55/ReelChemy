/// <reference lib="dom" />
// Exports a numbered clip from the editor and compares the download with the
// preview: pictures, captions and sound around every cut.
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, type Page, test } from "@playwright/test";
import { buildSchedule, type EdlOperation, type EdlV1, mapOutputFrameToSourceFrame, placeWord } from "../../packages/edl/src/index.ts";
import { buildAudioTrack, decodeWav } from "../../packages/remotion/src/audio-track.ts";
import { getCaptionPages, pageAt } from "../../packages/remotion/src/captions/pages.ts";
import { getShots } from "../../packages/remotion/src/scenes/stage.ts";
import { downloadExport, exportPanel, expectSeek, position } from "./editor.ts";
import { compareSound, HIGHLIGHT, readMarks, readSound, sameBox } from "./markers.ts";
import { mediaTools } from "./media.ts";
import { makeNumberedMedia } from "./numbered.ts";
import { words } from "./project.ts";

const PER_FRAME = 1_600;
export const note = (type: string, value: unknown) => {
  test.info().annotations.push({ type, description: JSON.stringify(value) });
  console.log(`parity ${type}: ${JSON.stringify(value)}`);
};

/** Every word has its own width, so the highlight moves with each. */
export const operations: EdlOperation[] = [
  { op: "update_caption_style", patch: { preset: "highlight-box", highlightColor: HIGHLIGHT, uppercase: false } },
  ...words.map(({ id }, i) => ({ op: "update_word_text" as const, wordId: id, text: "mno".repeat(1 + ((i * 3) % 5)).slice(0, 2 + ((i * 7) % 11)) })),
  // On the first word after a cut, and in the middle of a part.
  { op: "add_sfx", sfx: { type: "pop", anchorWordId: "w_0007", volume: 1 } },
  { op: "add_sfx", sfx: { type: "ding", anchorWordId: "w_0011", volume: 0.5 } },
  { op: "add_sfx", sfx: { type: "whoosh", anchorWordId: "w_0014", volume: 0.8 } },
];

const mono = (bytes: Uint8Array) => {
  const { channels, samples } = decodeWav(bytes);
  return Float32Array.from({ length: samples.length / channels }, (_, i) => {
    let sum = 0;
    for (let c = 0; c < channels; c += 1) sum += samples[i * channels + c]! / 32_768;
    return sum / channels;
  });
};

async function playerMarks(page: Page) {
  const box = (await page.locator(".__remotion-player").boundingBox())!;
  const clip = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) };
  return readMarks(await page.screenshot({ clip }))[0]!;
}

/**
 * The project must be open in the editor. A cloud worker draws captions with
 * other fonts, so there only their timing must match, not every edge.
 */
export async function exportAndCompare(page: Page, edl: EdlV1, folder: string, { sameFonts = true } = {}) {
  const schedule = buildSchedule(edl.keepSegments);
  const { ranges, durationInFrames } = schedule;
  const cuts = ranges.slice(1).map((range) => range.outputStartFrame);
  expect(cuts.length).toBeGreaterThanOrEqual(3);

  await exportPanel(page).getByRole("button", { name: "Export version 1" }).click();
  await expect(exportPanel(page).getByRole("status")).toHaveText("Version 1 is ready.", { timeout: 200_000 });
  const file = path.join(folder, "export.mp4");
  await downloadExport(page, file);

  // Every picture is the right one, so nothing drifts.
  const marks = readMarks(file);
  expect(marks.map(({ source }) => source)).toEqual(
    Array.from({ length: durationInFrames }, (_, frame) => mapOutputFrameToSourceFrame(schedule, frame)),
  );

  // The highlight moves exactly when a word starts, and goes with its page.
  const pages = getCaptionPages(edl);
  const spokenAt = (frame: number) => {
    const shown = pageAt(pages, frame);
    return shown?.words.findLast((word) => word.startFrame <= frame)?.id;
  };
  const wanted: number[] = [];
  const seen: number[] = [];
  for (let frame = 1; frame < durationInFrames; frame += 1) {
    if (spokenAt(frame) !== spokenAt(frame - 1)) wanted.push(frame);
    if (!sameBox(marks[frame]!.box, marks[frame - 1]!.box)) seen.push(frame);
  }
  expect(wanted.length).toBeGreaterThan(15);
  expect(seen).toEqual(wanted);

  // The player shows the same around each cut, sound effect and new word.
  const cueFrames = edl.sfx.map(({ anchorWordId }) => placeWord(schedule, edl.words.find((w) => w.id === anchorWordId)!)!.startFrame);
  const around = [...new Set([...cuts, ...cueFrames, ...wanted.slice(0, 4)].flatMap((at) => [at - 1, at, at + 1]))].sort((a, b) => a - b);
  let farthest = 0;
  for (const frame of around) {
    await expectSeek(page, edl, frame);
    const player = await playerMarks(page);
    const exported = marks[frame]!;
    expect(player.source, `picture at ${frame}`).toBe(exported.source);
    const both = `caption at ${frame}: ${JSON.stringify([player.box, exported.box])}`;
    if (sameFonts) expect(sameBox(player.box, exported.box, 3), both).toBe(true);
    else expect(player.box === null, both).toBe(exported.box === null);
    player.box?.forEach((edge, i) => (farthest = Math.max(farthest, Math.abs(edge - exported.box![i]!))));
  }
  note("pictures", { frames: durationInFrames, cuts, captionChanges: wanted.length, comparedInPlayer: around.length, farthestCaptionEdgePx: farthest });

  // Sound: the samples both play, and the effects at their words.
  const { audio } = await makeNumberedMedia(12);
  const speech = mono(buildAudioTrack(audio, edl.keepSegments));
  const full = Float32Array.from(speech);
  const effects = await Promise.all(
    edl.sfx.map(async (cue, i) => {
      const samples = mono(await readFile(`packages/remotion/public/sfx/${cue.type}.wav`)).map((s) => s * cue.volume);
      const start = cueFrames[i]! * PER_FRAME;
      samples.forEach((sample, at) => {
        if (start + at < full.length) full[start + at]! += sample;
      });
      return { type: cue.type, start, samples };
    }),
  );
  const sound = readSound(file);
  expect(Math.abs(sound.length - durationInFrames * PER_FRAME)).toBeLessThanOrEqual(1_024);
  const joins = cuts.map((cut) => {
    const at = cut * PER_FRAME;
    const found = compareSound(full, sound, at - 2_400, at + 2_400);
    // A click would leave a peak at the join that the reference does not have.
    const peak = (from: number, to: number) => {
      let most = 0;
      for (let i = from; i < to; i += 1) most = Math.max(most, Math.abs(sound[i]! - full[i]! * found.gain));
      return most;
    };
    return { cut, ...found, peakAtJoin: peak(at - 240, at + 240), peakAround: Math.max(peak(at - 4_800, at - 240), peak(at + 240, at + 4_800)) };
  });
  const cues = effects.map(({ type, start, samples }) => {
    // What is left without the speech is the effect.
    const rest = sound.map((sample, i) => sample - (speech[i] ?? 0));
    const alone = new Float32Array(sound.length);
    alone.set(samples.subarray(0, alone.length - start), start);
    return { type, frame: start / PER_FRAME, ...compareSound(alone, rest, start, Math.min(start + 4_800, sound.length)) };
  });
  note("sound", { samples: sound.length, wanted: durationInFrames * PER_FRAME, joins, cues });
  for (const { lag, likeness, gain, peakAtJoin, peakAround } of joins) {
    expect(Math.abs(lag)).toBeLessThanOrEqual(1);
    expect(likeness).toBeGreaterThan(0.99);
    expect(Math.abs(gain - 1)).toBeLessThan(0.03);
    expect(peakAtJoin).toBeLessThan(Math.max(0.02, peakAround * 1.5));
  }
  for (const { lag, likeness, gain } of cues) {
    expect(Math.abs(lag)).toBeLessThanOrEqual(1);
    expect(likeness).toBeGreaterThan(0.95);
    expect(Math.abs(gain - 1)).toBeLessThan(0.03);
  }
}

/** Small enough to forgive the video codec, large enough for every word. */
const GRID = { width: 54, height: 96 };

/** Before shrinking. FFmpeg rounds a shrunk YUV picture to darker colors. */
const EXACT_RGB = "scale=flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=gbrp";

/** The picture as a grid of colors, averaged over each cell. */
async function readGrid(input: string[], body?: Buffer): Promise<Buffer> {
  const run = promisify(execFile)(
    mediaTools.FFMPEG_PATH,
    ["-v", "error", ...input, "-frames:v", "1", "-vf", `${EXACT_RGB},scale=${GRID.width}:${GRID.height}:flags=area,format=rgb24`, "-f", "rawvideo", "-"],
    { encoding: "buffer", maxBuffer: 1e7 },
  );
  if (body) run.child.stdin?.end(body);
  return (await run).stdout;
}

/** How far two pictures differ: on average, and in the worst twentieth of cells. */
function difference(a: Buffer, b: Buffer) {
  const cells = Array.from({ length: a.length / 3 }, (_, i) =>
    Math.max(...[0, 1, 2].map((channel) => Math.abs(a[i * 3 + channel]! - b[i * 3 + channel]!))),
  ).sort((x, y) => x - y);
  return { mean: cells.reduce((sum, value) => sum + value, 0) / cells.length, worst: cells[Math.floor(cells.length * 0.95)]! };
}

/** Compares the pictures around every move, reveal and hold of the scenes. */
export async function exportAndCompareScenes(page: Page, edl: EdlV1, folder: string) {
  const shots = getShots(edl);
  const { durationInFrames } = buildSchedule(edl.keepSegments);
  expect(shots.filter(({ scene }) => scene)).toHaveLength(edl.scenes?.length ?? 0);
  await exportPanel(page).getByRole("button", { name: "Export version 1" }).click();
  await expect(exportPanel(page).getByRole("status")).toHaveText("Version 1 is ready.", { timeout: 200_000 });
  const file = path.join(folder, "scenes.mp4");
  await downloadExport(page, file);

  const frames = new Set([0, durationInFrames - 1]);
  for (const { startFrame, endFrame, revealFrames, framingFrame } of shots) {
    for (const frame of [startFrame - 4, startFrame, startFrame + 5, Math.round((startFrame + endFrame) / 2), framingFrame + 3, ...revealFrames.flatMap((at) => [at, at + 6, at + 20])]) {
      if (frame >= 0 && frame < durationInFrames) frames.add(frame);
    }
  }
  const box = (await page.locator(".__remotion-player").boundingBox())!;
  const clip = { x: Math.ceil(box.x), y: Math.ceil(box.y), width: Math.floor(box.width) - 1, height: Math.floor(box.height) - 1 };
  const found: { frame: number; mean: number; worst: number }[] = [];
  for (const frame of [...frames].sort((a, b) => a - b)) {
    const exported = await readGrid(["-ss", String((frame + 0.5) / 30 - 1 / 60), "-i", file]);
    await position(page).fill(String(frame));
    let last = { mean: 255, worst: 255 };
    // The video in the player needs a moment to reach its frame.
    await expect
      .poll(async () => (last = difference(exported, await readGrid(["-f", "image2pipe", "-c:v", "png", "-i", "-"], await page.screenshot({ clip })))).mean, {
        message: `the pictures at frame ${frame}`, timeout: 10_000,
      })
      .toBeLessThan(6);
    found.push({ frame, ...last });
  }
  const top = (key: "mean" | "worst") => Number(Math.max(...found.map((one) => one[key])).toFixed(1));
  note("scenes", { compared: found.length, largestMeanOf255: top("mean"), largestWorstOf255: top("worst") });
  expect(top("worst")).toBeLessThan(40);
}
