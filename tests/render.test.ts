// Exports real videos through the real worker server, Remotion and FFmpeg.
// Storage and the web app are stand-ins, so nothing leaves this machine.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import {
  applyPatch,
  buildSchedule,
  compileInitialEdl,
  type EdlV1,
  mapOutputFrameToSourceFrame,
} from "../packages/edl/src/index.ts";
import { BAR, filmFor, withDrawing } from "./fixtures/graphic-film.ts";
import { planMusic } from "../packages/remotion/src/music-plan.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { framesKey as webFramesKey } from "../apps/web/src/lib/keyframes.ts";
import { stillsKey as webStillsKey } from "../apps/web/src/lib/stills.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { createWorkerServer } from "../workers/media-worker/src/local-server.ts";
import { runProcess } from "../workers/media-worker/src/process.ts";
import { checkExport } from "../workers/media-worker/src/export-checks.ts";
import { normalizeMusic } from "../workers/media-worker/src/music.ts";
import { createFramesHandler, framesKey } from "../workers/media-worker/src/frames.ts";
import { createRenderHandler, exportKey } from "../workers/media-worker/src/render.ts";
import { createStillsHandler, stillsKey } from "../workers/media-worker/src/stills.ts";
import { verifySignature } from "../workers/media-worker/src/transport.ts";
import { draw, FACE, filmOf, SIZE } from "./fixtures/drawn-person.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";
import { makeNumberedMedia, readFrameNumbers } from "./fixtures/numbered.ts";
import { findRenderBrowser, makeBundle } from "./fixtures/render-browser.ts";

vi.setConfig({ testTimeout: 120_000 });

const web = fakeEnv();
const env = parseWorkerEnv({
  NODE_ENV: "test",
  ...mediaTools,
  ...findRenderBrowser(),
  APP_ORIGIN: web.APP_ORIGIN,
  R2_ACCOUNT_ID: web.R2_ACCOUNT_ID,
  R2_BUCKET: web.R2_BUCKET,
  WORKER_DISPATCH_KEY: web.WORKER_DISPATCH_KEY,
  WORKER_CALLBACK_KEY: web.WORKER_CALLBACK_KEY,
});
const STORE = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/`;
const CALLBACK = `${env.APP_ORIGIN}/api/webhooks/worker/render`;
const SECRET = "X-Amz-Signature=must-not-leak";
const realFetch = fetch;

type Event = { type: string; progressPct?: number; errorCode?: string } & Record<string, unknown>;

let home = "";
let scratch = "";
let media: Awaited<ReturnType<typeof makeNumberedMedia>>;
let long: EdlV1;
let short: EdlV1;
let pictured: EdlV1;
let picture: Buffer;
let person: Buffer;
let song: Buffer;
let film: Buffer;
const assetId = randomUUID();
beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "reelchemy-render-test-"));
  [media] = await Promise.all([makeNumberedMedia(4), makeBundle()]);
  const analysis = { sourceDurationMs: media.durationMs, silences: [{ startMs: 1_000, endMs: 2_100 }] };
  const words = [200, 2_300, 3_000].map((startMs, i) => ({
    id: `w_000${i + 1}`,
    text: ["PRIVATE", "नमस्ते", "end"][i]!,
    startMs,
    endMs: startMs + 400,
    confidence: 0.9,
    isFiller: false,
    timing: "measured" as const,
  }));
  long = compileInitialEdl(words, analysis);
  const patched = applyPatch(
    long,
    {
      summary: "x",
      operations: [
        { op: "add_overlay", overlay: { text: "Title", anchorWordId: "w_0001", durationMs: 800, position: "top", scale: 1 } },
      ],
    },
    analysis,
    "request",
  );
  if (!patched.ok) throw new Error(patched.error.message);
  // As in old projects. The sound no longer exists, and nothing may ask for it.
  long = { ...patched.edl, sfx: [{ id: "sfx_1", type: "pop", anchorWordId: "w_0002", volume: 1 }] };
  short = { ...long, keepSegments: [{ id: "seg_a", startMs: 0, endMs: 500 }] };

  const file = path.join(home, "picture.png");
  await ffmpeg(["-f", "lavfi", "-i", "color=0x20A040:s=300x200", "-frames:v", "1", file]);
  picture = await readFile(file);
  const shown = applyPatch(
    long,
    {
      summary: "x",
      operations: [{
        op: "add_scene",
        scene: {
          firstWordId: "w_0001", lastWordId: "w_0003", purpose: "Show it", layout: "graphic",
          framing: { move: "hold", wordId: null }, heading: null, reveals: [], returnsTo: null,
          elements: [{ kind: "asset", version: 1, assetId, treatment: "card" }],
        },
      }],
    },
    analysis,
    "request",
    { assetIds: [assetId] },
  );
  if (!shown.ok) throw new Error(shown.error.message);
  pictured = shown.edl;
}, 180_000);
afterAll(() => rm(home, { recursive: true, force: true, maxRetries: 5 }));

let events: Event[] = [];
let stored: Map<string, Buffer>;
let onCallback: (event: Event) => number;
let onStore: () => number;
let onRead: () => number;
let cleanups: (() => void)[] = [];
beforeEach(async () => {
  scratch = await mkdtemp(path.join(home, "scratch-"));
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, scratch);
  events = [];
  stored = new Map();
  onCallback = () => 204;
  onStore = () => 200;
  onRead = () => 200;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("http://127.0.0.1:")) return realFetch(url, init);
    if (url === CALLBACK) {
      const body = Buffer.from(init?.body as Uint8Array<ArrayBuffer>);
      const headers = new Headers(init?.headers);
      const signed = { method: "POST", path: new URL(CALLBACK).pathname, body, header: (name: string) => headers.get(name) };
      expect(verifySignature(env.WORKER_CALLBACK_KEY, signed)).not.toBeNull();
      expect(body.toString()).not.toMatch(/must-not-leak|PRIVATE/);
      const event = JSON.parse(body.toString()) as Event;
      // Temporary files are gone before the web app hears of an ending.
      if (event.type !== "progress") expect(await readdir(scratch)).toEqual([]);
      events.push(event);
      return new Response(null, { status: onCallback(event) });
    }
    if (!url.startsWith(`${STORE}derived/`)) throw new Error(`unexpected request: ${url}`);
    if (init?.method === "PUT") {
      const status = onStore();
      expect(new Headers(init.headers).get("if-none-match")).toBe("*");
      if (status === 200) stored.set(url.split("?")[0]!.slice(STORE.length), Buffer.from(await (init.body as Blob).arrayBuffer()));
      return new Response(null, { status });
    }
    const status = onRead();
    return new Response(status === 200 ? new Uint8Array(url.includes("person/master.mp4") ? person : url.includes("master.mp4") ? media.master : url.includes("picture.png") ? picture : url.includes("music.m4a") ? song : url.includes("graphic.webm") ? film : media.audio) : null, { status });
  });
});
afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function makeJob(edl: EdlV1, changes: Record<string, unknown> = {}) {
  const [jobId, projectId, ingestId] = [randomUUID(), randomUUID(), randomUUID()];
  const folder = `${STORE}derived/${projectId}/${ingestId}`;
  return {
    jobId,
    kind: "render",
    projectId,
    callbackUrl: CALLBACK,
    deadline: new Date(Date.now() + 100_000).toISOString(),
    edl,
    media: { masterUrl: `${folder}/master.mp4?${SECRET}`, audioUrl: `${folder}/audio.wav?${SECRET}` },
    outputUrl: `${STORE}${exportKey(projectId, jobId)}?${SECRET}`,
    ...changes,
  };
}

/** Sends the job as the web app would, and waits until the worker is done. */
async function run(...jobs: ReturnType<typeof makeJob>[]) {
  const logs: string[] = [];
  const server = createWorkerServer({ env, handlers: { render: createRenderHandler(env), stills: createStillsHandler(env), frames: createFramesHandler(env) }, log: (line) => logs.push(line) });
  cleanups.push(() => server.close());
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  for (const job of jobs) {
    const body = Buffer.from(JSON.stringify(job));
    const response = await fetch(`http://127.0.0.1:${port}/jobs/${job.kind}`, {
      method: "POST",
      headers: signedHeaders(env.WORKER_DISPATCH_KEY, { method: "POST", path: `/jobs/${job.kind}`, jobId: job.jobId, body }),
      body,
    });
    expect(response.status).toBe(202);
  }
  await vi.waitFor(() => expect(logs).toHaveLength(jobs.length), { timeout: 100_000, interval: 50 });
  expect(await readdir(scratch)).toEqual([]);
  expect(logs.join()).not.toMatch(/must-not-leak|PRIVATE/);
  return logs;
}
const endings = () => events.filter(({ type }) => type !== "progress");

it("exports the frozen edit, frame by frame", async () => {
  const job = makeJob(long);
  await run(job);
  const schedule = buildSchedule(long.keepSegments);
  const key = exportKey(job.projectId, job.jobId);
  const file = stored.get(key)!;
  expect(endings()).toEqual([
    {
      type: "succeeded",
      jobId: job.jobId,
      latencyMs: expect.any(Number) as number,
      outputKey: key,
      bytes: file.length,
      frames: schedule.durationInFrames,
      // The test sound is a tone, and nothing in it is black or cut.
      checks: { loudness: expect.any(Number) as number, blackMs: 0, cutWords: 0, cutFaceFrames: 0 },
    },
  ]);
  const progress = events.filter(({ type }) => type === "progress").map(({ progressPct }) => progressPct!);
  expect(progress.length).toBeGreaterThan(2);
  expect(progress).toEqual([...new Set(progress)].sort((a, b) => a - b));
  expect(progress.at(-1)).toBeLessThan(100);

  const output = path.join(home, "export.mp4");
  await writeFile(output, file);
  const probe = JSON.parse(
    await runProcess(env.FFPROBE_PATH, ["-v", "error", "-count_frames", "-show_streams", "-of", "json", output], { timeoutMs: 30_000 }),
  ) as { streams: Record<string, unknown>[] };
  expect(probe.streams).toMatchObject([
    {
      codec_name: "h264",
      width: 1080,
      height: 1920,
      pix_fmt: "yuv420p",
      r_frame_rate: "30/1",
      avg_frame_rate: "30/1",
      color_space: "bt709",
      nb_read_frames: String(schedule.durationInFrames),
    },
    { codec_name: "aac", sample_rate: "48000", channels: 2 },
  ]);
  const seconds = schedule.durationInFrames / 30;
  expect(Math.abs(Number(probe.streams[1]!.duration) - seconds)).toBeLessThan(0.05);
  // Starts playing before the whole file has arrived.
  expect(file.indexOf("moov")).toBeLessThan(file.indexOf("mdat"));

  // The cut is exactly where the preview has it.
  expect(readFrameNumbers(output)).toEqual(
    Array.from({ length: schedule.durationInFrames }, (_, frame) => mapOutputFrameToSourceFrame(schedule, frame)),
  );
});

it("draws the pictures of the edit, and never leaves one out", async () => {
  const job = makeJob(pictured);
  const asset = {
    assetId, contentType: "image/png", width: 300, height: 200, bytes: picture.length,
    url: job.media.masterUrl.replace("master.mp4", "picture.png"),
  };
  await run({ ...job, assets: [asset] } as typeof job);
  expect(endings()).toMatchObject([{ type: "succeeded" }]);
  const output = path.join(home, "pictured.mp4");
  await writeFile(output, stored.get(exportKey(job.projectId, job.jobId))!);
  const pixel = path.join(home, "pictured.rgb");
  await ffmpeg(["-ss", "1", "-i", output, "-frames:v", "1", "-vf", "crop=80:80:500:860,scale=1:1,format=rgb24", "-f", "rawvideo", pixel]);
  const [r = 0, g = 0, b = 0] = await readFile(pixel);
  expect([r < 60, g > 130, b < 90], `${r}, ${g}, ${b}`).toEqual([true, true, true]);

  events = [];
  stored.clear();
  await run(makeJob(pictured), makeJob(pictured, { assets: [{ ...asset, url: `${STORE}derived/${randomUUID()}/x/picture.png` }] }));
  expect(endings()).toMatchObject([{ errorCode: "render_asset_missing" }, { errorCode: "download_url_not_allowed" }]);
  const short = makeJob(pictured);
  await run({ ...short, assets: [{ ...asset, bytes: picture.length + 1, url: short.media.masterUrl.replace("master.mp4", "picture.png") }] } as typeof short);
  expect(endings().at(-1)).toMatchObject({ errorCode: "download_size_mismatch" });
  expect(stored.size).toBe(0);
});

it("lays a film that a model drew over the page, see-through, and only while it fits", { timeout: 300_000 }, async () => {
  // Short, because every frame of it is drawn three times.
  const start: EdlV1 = { ...long, overlays: [], keepSegments: [{ id: "seg_a", startMs: 0, endMs: 1_900 }] };
  const edl = withDrawing(start, { assetId, firstWordId: "w_0001", lastWordId: "w_0001" }, { sourceDurationMs: media.durationMs, silences: [] });
  const made = await filmFor(env, edl, path.join(home, "graphic-job"));
  film = made.bytes;
  // The same edit after somebody changed the colors: the film was drawn for others.
  const recolored: EdlV1 = { ...edl, captionStyle: { ...edl.captionStyle, highlightColor: "#00FFFF" } };
  const [job, other] = [makeJob(edl), makeJob(recolored)];
  const asset = { assetId, contentType: "video/webm", width: made.width, height: made.height, durationMs: made.durationMs, bytes: film.length, url: job.media.masterUrl.replace("master.mp4", "graphic.webm") };
  await run({ ...job, assets: [asset] } as typeof job);
  await run(other);
  // One without its film is refused, and the other does not ask for it.
  await run(makeJob(edl));
  expect(endings()).toMatchObject([{ type: "succeeded" }, { type: "succeeded" }, { errorCode: "render_asset_missing" }]);

  const framesOf = async ({ projectId, jobId }: typeof job, name: string) => {
    const [file, raw] = [path.join(home, `${name}.mp4`), path.join(home, `${name}.rgb`)];
    await writeFile(file, stored.get(exportKey(projectId, jobId))!);
    await ffmpeg(["-i", file, "-f", "rawvideo", "-pix_fmt", "rgb24", raw]);
    return readFile(raw);
  };
  const [withFilm, without] = [await framesOf(job, "drawn"), await framesOf(other, "stand-in")];
  const { x, y, width, height, startFrame, endFrame } = made.place;
  const pixel = (frames: Buffer, frame: number, left: number, top: number) => {
    const at = (frame * 1080 * 1920 + Math.round(y + top * height) * 1080 + Math.round(x + left * width)) * 3;
    return [...frames.subarray(at, at + 3)] as [number, number, number];
  };
  const near = (a: readonly number[], b: readonly number[], far = 14) => a.every((value, i) => Math.abs(value - b[i]!) <= far);
  const paper = pixel(withFilm, startFrame + 30, 0.02, 0.97);
  expect(near(paper, [250, 247, 241], 20), `${paper}`).toBe(true);
  for (let frame = startFrame + 12; frame < endFrame - 1; frame += 1) {
    // Solid blue on the left, half red over the paper in the middle, and nothing at the bottom.
    const [solid, half, empty] = [pixel(withFilm, frame, 0.02, 0.1), pixel(withFilm, frame, 0.5, 0.5), pixel(withFilm, frame, 0.02, 0.97)];
    expect(near(solid, [0, 0, 255], 24), `frame ${frame}: solid ${solid}`).toBe(true);
    expect(near(half, [(255 + paper[0]) / 2, paper[1] / 2, paper[2] / 2], 24), `frame ${frame}: half ${half}`).toBe(true);
    expect(near(empty, paper), `frame ${frame}: empty ${empty}`).toBe(true);
    // The bar grows with the scene, so this also says which frame of the film it is.
    let end = 0;
    for (let column = 0; column < 1; column += 0.0025) if (near(pixel(withFilm, frame, column, 0.1), [0, 0, 255], 60)) end = column;
    expect(Math.abs(end - BAR(frame - startFrame, endFrame - startFrame)), `frame ${frame}: bar ${end}`).toBeLessThan(0.007);
  }
  // Nothing of the film is in the other one.
  expect(near(pixel(without, startFrame + 30, 0.02, 0.1), [0, 0, 255], 60)).toBe(false);
});

it("plays the music of the user under the speech, quieter while somebody speaks", { timeout: 240_000 }, async () => {
  // Far above everything in the test sound, so that both can be told apart.
  const TONE = 8_000;
  const source = path.join(home, "tone.wav");
  await ffmpeg(["-f", "lavfi", "-i", `sine=${TONE}:d=3:r=48000`, source]);
  const made = await normalizeMusic(env, "audio/wav", source, home, new AbortController().signal);
  song = await readFile(made.file);
  // The whole clip, with a pause of almost two seconds between two words.
  const whole: EdlV1 = { ...long, keepSegments: [{ id: "seg_a", startMs: 0, endMs: 4_000 }] };
  const edl: EdlV1 = { ...whole, music: { assetId, volume: 0.8, duck: 0.75 } };
  const [plain, job] = [makeJob(whole), makeJob(edl)];
  const asset = { assetId, contentType: "audio/mp4", bytes: song.length, url: job.media.masterUrl.replace("master.mp4", "music.m4a") };
  await run(plain);
  await run({ ...job, assets: [asset] } as typeof job);
  expect(endings()).toMatchObject([{ type: "succeeded" }, { type: "succeeded" }]);

  const samplesOf = async ({ projectId, jobId }: typeof job, name: string, filter: string) => {
    const [file, raw] = [path.join(home, `${name}.mp4`), path.join(home, `${name}.f32`)];
    await writeFile(file, stored.get(exportKey(projectId, jobId))!);
    await ffmpeg(["-i", file, "-af", filter, "-ac", "1", "-ar", "48000", "-f", "f32le", raw]);
    const bytes = await readFile(raw);
    return Float32Array.from({ length: bytes.length / 4 }, (_, i) => bytes.readFloatLE(i * 4));
  };
  /** How loud the tone is in one frame of the video. */
  const toneAt = (samples: Float32Array, frame: number) => {
    let [real, imaginary] = [0, 0];
    for (let i = frame * 1_600; i < (frame + 1) * 1_600; i += 1) {
      real += samples[i]! * Math.cos((2 * Math.PI * TONE * i) / 48_000);
      imaginary += samples[i]! * Math.sin((2 * Math.PI * TONE * i) / 48_000);
    }
    return Math.hypot(real, imaginary) / 800;
  };
  const levels = planMusic(edl);
  const heard = await samplesOf(job, "music", "anull");
  const loud = toneAt(heard, 45) / levels[45]!;
  expect(levels[45]).toBeCloseTo(0.8, 5);
  expect(loud).toBeGreaterThan(0.02);
  // Frame by frame what the plan says: down under words, up in the pause, gone at the end.
  // Not the first one, in which the piece itself only begins.
  levels.forEach((level, frame) => frame > 0 && expect(Math.abs(toneAt(heard, frame) / loud - level), `frame ${frame}`).toBeLessThan(0.06));
  expect(toneAt(heard, 72) / toneAt(heard, 45)).toBeLessThan(0.3);
  expect(toneAt(await samplesOf(plain, "plain", "anull"), 45)).toBeLessThan(loud * 0.02);

  // The speech below it is the same, at the same moment.
  const [before, after] = [await samplesOf(plain, "plain", "lowpass=2000,lowpass=2000,lowpass=2000"), await samplesOf(job, "music", "lowpass=2000,lowpass=2000,lowpass=2000")];
  expect(after.length).toBe(before.length);
  const energy = (samples: Float32Array) => Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
  expect(energy(after.map((value, i) => value - before[i]!))).toBeLessThan(energy(before) * 0.1);
});

it("never leaves the music out without saying so", async () => {
  song = Buffer.from("not read");
  const edl: EdlV1 = { ...short, music: { assetId, volume: 0.6, duck: 0.7 } };
  const job = makeJob(edl);
  const url = job.media.masterUrl.replace("master.mp4", "music.m4a");
  const asset = { assetId, contentType: "audio/mp4", bytes: song.length, url };
  await run(
    makeJob(edl),
    makeJob(edl, { assets: [{ ...asset, assetId: randomUUID() }] }),
    // A picture under the name of the music, and another size than was stored.
    makeJob(edl, { assets: [{ ...asset, contentType: "image/png", width: 3, height: 2 }] }),
    { ...job, assets: [{ ...asset, bytes: song.length + 1 }] } as typeof job,
  );
  expect(endings().map((event) => event.errorCode)).toEqual(["render_asset_missing", "render_asset_missing", "render_asset_missing", "download_size_mismatch"]);
  expect(stored.size).toBe(0);
});

it("measures how loud a file is, and how long it is black", async () => {
  const file = path.join(home, "black.mp4");
  const color = (name: string, seconds: number) => ["-f", "lavfi", "-i", `color=${name}:s=160x90:r=30:d=${seconds}`];
  await ffmpeg([
    ...color("black", 0.5), ...color("white", 0.7), ...color("black", 0.1), ...color("white", 0.7), ...color("black", 1), "-f", "lavfi", "-i", "sine=1000:d=3:r=48000",
    "-filter_complex", "[0][1][2][3][4]concat=n=5,format=yuv420p[v]", "-map", "[v]", "-map", "5:a", file,
  ]);
  const edl: EdlV1 = { ...long, keepSegments: [{ id: "seg_a", startMs: 0, endMs: 3_000 }] };
  const checks = await checkExport(env, file, edl, new AbortController().signal);
  // The short flash in the middle does not count.
  expect(checks).toMatchObject({ blackMs: 1_500, cutFaceFrames: 0 });
  expect(checks.loudness).toBeGreaterThan(-30);
  expect(checks.loudness).toBeLessThan(-10);
  // An export is never held back because it could not be measured.
  expect(await checkExport(env, path.join(home, "gone.mp4"), edl, new AbortController().signal)).toMatchObject({ loudness: null, blackMs: 0 });
});

it("draws stills of an edit that is not saved yet, and tells nobody", async () => {
  const base = makeJob(long);
  const job = { ...base, kind: "stills", callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/stills`, masterUrl: base.media.masterUrl, frames: [40, 5], outputUrl: `${STORE}${stillsKey(base.projectId, base.jobId)}?${SECRET}` };
  await run(job);
  expect(events).toEqual([]);
  const { stills } = JSON.parse(stored.get(stillsKey(base.projectId, base.jobId))!.toString()) as { stills: string[] };
  expect(webStillsKey(base.projectId, base.jobId)).toBe(stillsKey(base.projectId, base.jobId));
  const files = await Promise.all(stills.map(async (still, index) => {
    const file = path.join(home, `still-${index}.jpg`);
    await writeFile(file, Buffer.from(still, "base64"));
    return file;
  }));
  const schedule = buildSchedule(long.keepSegments);
  const sizes = await Promise.all(files.map(async (file) =>
    (JSON.parse(await runProcess(env.FFPROBE_PATH, ["-v", "error", "-show_streams", "-of", "json", file], { timeoutMs: 30_000 })) as { streams: { width: number; height: number }[] }).streams[0]!));
  expect(sizes).toMatchObject([{ width: 540, height: 960 }, { width: 540, height: 960 }]);
  expect(files.flatMap((file) => readFrameNumbers(file))).toEqual([40, 5].map((frame) => mapOutputFrameToSourceFrame(schedule, frame)));

  // Nothing is stored for a job that is not right, and nobody waits for a word.
  stored.clear();
  const bad: ReturnType<typeof makeJob>[] = [{ ...job, jobId: randomUUID(), frames: [] } as typeof job, { ...job, jobId: randomUUID(), masterUrl: `${STORE}derived/${randomUUID()}/x/master.mp4` }];
  await run(...bad);
  expect([events, stored.size]).toEqual([[], 0]);
});

it("takes single frames out of the raw footage, and tells nobody", async () => {
  const { edl: _, ...base } = makeJob(long);
  const job = { ...base, kind: "frames", callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/frames`, masterUrl: base.media.masterUrl, frames: [40, 5, 0, 119], size: 512, outputUrl: `${STORE}${framesKey(base.projectId, base.jobId)}?${SECRET}` };
  const send = (changes: object = {}) => run({ ...job, ...changes } as unknown as ReturnType<typeof makeJob>);
  await send();
  expect(webFramesKey(base.projectId, base.jobId)).toBe(framesKey(base.projectId, base.jobId));
  const { stills } = JSON.parse(stored.get(framesKey(base.projectId, base.jobId))!.toString()) as { stills: string[] };
  const files = await Promise.all(stills.map(async (still, index) => {
    const file = path.join(home, `raw-${index}.jpg`);
    await writeFile(file, Buffer.from(still, "base64"));
    return file;
  }));
  // Exactly those frames, in that order, and small.
  expect(files.flatMap((file) => readFrameNumbers(file))).toEqual([40, 5, 0, 119]);
  const seen = JSON.parse(await runProcess(env.FFPROBE_PATH, ["-v", "error", "-show_streams", "-of", "json", files[0]!], { timeoutMs: 30_000 })) as { streams: object[] };
  expect(seen.streams).toMatchObject([{ codec_name: "mjpeg", width: 288, height: 512 }]);

  stored.clear();
  const foreign = `${STORE}derived/${randomUUID()}/x/master.mp4`;
  for (const changes of [{ frames: [] }, { frames: [4_000] }, { size: 9_999 }, { masterUrl: foreign }]) await send({ ...changes, jobId: randomUUID() });
  expect([events, stored.size]).toEqual([[], 0]);
});

it("puts giant words behind the head", async () => {
  const film = path.join(home, "person.mp4");
  await filmOf(Array<ReturnType<typeof draw>>(Math.ceil((media.durationMs * 30) / 1_000)).fill(draw()), film);
  person = await readFile(film);
  const analysis = { sourceDurationMs: media.durationMs, silences: [{ startMs: 1_000, endMs: 2_100 }] };
  const words = long.words.map(({ id, startMs, endMs }) => ({ id, text: "MMMMM", startMs, endMs, confidence: 0.9, isFiller: false, timing: "measured" as const }));
  const plain = compileInitialEdl(words, analysis, "gentle", { format: "horizontal", picture: SIZE, shots: [{ startMs: 0, endMs: media.durationMs, faces: [FACE] }] });
  const scene = {
    firstWordId: "w_0001", lastWordId: "w_0003", purpose: "x", layout: "speaker" as const, framing: { move: "hold" as const, wordId: null }, heading: null, reveals: [], returnsTo: null,
    elements: [{ kind: "giant" as const, version: 1 as const, wordIds: ["w_0001"] }],
  };
  const giant = applyPatch(plain, { summary: "x", operations: [{ op: "add_scene", scene }] }, analysis, "request", { requestedBy: "director" });
  if (!giant.ok) throw new Error(giant.error.message);
  const job = makeJob(giant.edl);
  job.media.masterUrl = `${STORE}derived/${job.projectId}/person/master.mp4?${SECRET}`;
  await run(job);
  expect(endings()).toMatchObject([{ type: "succeeded" }]);

  const [output, raw] = [path.join(home, "giant.mp4"), path.join(home, "giant.gray")];
  await writeFile(output, stored.get(exportKey(job.projectId, job.jobId))!);
  await ffmpeg(["-ss", "1", "-i", output, "-frames:v", "1", "-vf", "scale=640:360", "-f", "rawvideo", "-pix_fmt", "gray", raw]);
  const pixels = await readFile(raw);
  /** The share of a box that is as bright as the letters. Nothing in the drawing is. */
  const white = (left: number, top: number, right: number, bottom: number) => {
    let count = 0;
    for (let y = top; y < bottom; y += 1) for (let x = left; x < right; x += 1) if (pixels[y * 640 + x]! > 225) count += 1;
    return count / ((right - left) * (bottom - top));
  };
  // Left and right of the head and above it, but not on it. Its hair begins at y = 63.
  expect(white(120, 30, 255, 180)).toBeGreaterThan(0.1);
  expect(white(385, 30, 520, 180)).toBeGreaterThan(0.1);
  expect(white(285, 85, 355, 200)).toBe(0);
});

it("reports a file that could not be stored, and renders the next one", async () => {
  let puts = 0;
  onStore = () => (++puts === 1 ? 403 : 200);
  const [first, second] = [makeJob(short), makeJob(short)];
  await run(first, second);
  expect(endings()).toMatchObject([
    { type: "failed", jobId: first.jobId, errorCode: "upload_url_expired" },
    { type: "succeeded", jobId: second.jobId, frames: 15 },
  ]);
  expect([...stored.keys()]).toEqual([exportKey(second.projectId, second.jobId)]);
});

it.each<[string, () => Record<string, unknown>, string]>([
  ["another project's files", () => ({ media: makeJob(short).media }), "download_url_not_allowed"],
  ["another place to store", () => ({ outputUrl: makeJob(short).outputUrl }), "upload_url_not_allowed"],
  ["a broken edit", () => ({ edl: { ...short, keepSegments: [] } }), "render_invalid_job"],
])("refuses %s", async (_name, changes, errorCode) => {
  await run(makeJob(short, changes()));
  expect(endings()).toMatchObject([{ type: "failed", errorCode }]);
  expect(stored.size).toBe(0);
});

it("says when the files are gone", async () => {
  onRead = () => 404;
  await run(makeJob(short));
  expect(endings()).toMatchObject([{ errorCode: "download_source_missing" }]);
});

it("stops at the deadline and leaves nothing behind", async () => {
  await run(makeJob(long, { deadline: new Date(Date.now() + 4_000).toISOString() }));
  expect(endings()).toMatchObject([{ type: "failed", errorCode: "render_deadline" }]);
  expect(stored.size).toBe(0);
});

it("stops quietly when the web app has closed the attempt", async () => {
  onCallback = ({ progressPct = 0 }) => (progressPct > 1 ? 409 : 204);
  await run(makeJob(long));
  expect(endings()).toEqual([]);
  expect(stored.size).toBe(0);
});
