// Reads whole reference videos through the real worker server and FFmpeg: a
// drawn person with captions in the picture, and then a page without anybody.
// Storage, the speech provider and the web app are stand-ins.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { themeStillsKey } from "../apps/web/src/lib/style-stills.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { ReferenceMeasuresSchema } from "../packages/edl/src/index.ts";
import { analyze, readOptions } from "../scripts/styles-reference.ts";
import { readStyles, STYLE_FOLDERS } from "../scripts/styles.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { framesKey } from "../workers/media-worker/src/frames.ts";
import { createWorkerServer } from "../workers/media-worker/src/local-server.ts";
import { createReferenceHandler } from "../workers/media-worker/src/reference/job.ts";
import { draw, filmOf } from "./fixtures/drawn-person.ts";
import { ffmpeg, makeClip, mediaTools } from "./fixtures/media.ts";

const web = fakeEnv();
const env = parseWorkerEnv({
  NODE_ENV: "test", ...mediaTools, APP_ORIGIN: web.APP_ORIGIN, R2_ACCOUNT_ID: web.R2_ACCOUNT_ID, R2_BUCKET: web.R2_BUCKET,
  WORKER_DISPATCH_KEY: web.WORKER_DISPATCH_KEY, WORKER_CALLBACK_KEY: web.WORKER_CALLBACK_KEY, DEEPGRAM_API_KEY: "deepgram-key-that-must-not-leak",
});
const STORE = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/`;
const CALLBACK = `${env.APP_ORIGIN}/api/webhooks/worker/reference`;
const SECRET = "X-Amz-Signature=must-not-leak";
const etag = '"abc123"';
const realFetch = fetch;

const said = "I spent every evening with invoices until one small change gave me my whole week back again for good".split(" ");
const EACH = 0.4;
/** As the speech provider answers. */
const speech = {
  metadata: { request_id: "r1", duration: 10, models: ["m"], model_info: { m: { name: "general-nova-3", version: "1", arch: "nova-3" } } },
  results: { channels: [{ alternatives: [{ transcript: said.join(" "), confidence: 0.98, words: said.map((word, index) => ({ word, punctuated_word: word, start: index * EACH, end: index * EACH + 0.35, confidence: 0.98 })) }] }] },
};
const PER_LINE = 3;
let folder = "";
let video = "";
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-reference-"));
  // One second of the person, which is then played eight times. After that comes a page.
  await filmOf(Array.from({ length: 30 }, () => draw()), path.join(folder, "person.mp4"));
  const font = path.resolve(import.meta.dirname, "../packages/remotion/public/fonts/Anton.ttf");
  const captions = Array.from({ length: Math.ceil(said.length / PER_LINE) }, (_, line) => {
    const [from, to] = [line * PER_LINE * EACH, (line + 1) * PER_LINE * EACH - 0.01];
    return `drawtext=fontfile=${font}:text='${said.slice(line * PER_LINE, (line + 1) * PER_LINE).join(" ")}':fontsize=68:fontcolor=white:borderw=3:x=(w-tw)/2:y=600:enable='between(t,${from.toFixed(2)},${to.toFixed(2)})'`;
  });
  video = path.join(folder, "reference.mp4");
  await ffmpeg([
    ...["-stream_loop", "7", "-i", path.join(folder, "person.mp4"), "-f", "lavfi", "-i", "color=c=0xF2EDE3:s=1280x720:r=30:d=2", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=10"],
    ...["-filter_complex", `[0:v]trim=duration=8,scale=1280:720,setpts=PTS-STARTPTS[a];[a][1:v]concat=n=2:v=1:a=0[b];[b]${captions.join(",")}[v]`, "-map", "[v]", "-map", "2:a"],
    ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", video],
  ]);
}, 60_000);
afterAll(() => rm(folder, { recursive: true, force: true }));

let scratch = "";
let source: Buffer;
let events: (Record<string, unknown> & { type: string })[] = [];
let stored = new Map<string, string>();
let hears: () => Response;
let stop = () => {};
beforeEach(async () => {
  scratch = await mkdtemp(path.join(folder, "scratch-"));
  for (const name of ["TEMP", "TMP", "TMPDIR"]) vi.stubEnv(name, scratch);
  source = await readFile(video);
  [events, stored, hears] = [[], new Map(), () => Response.json(speech)];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(`${STORE}raw/`)) return new Response(new Uint8Array(source), { headers: { etag, "content-length": String(source.length) } });
    if (url.startsWith(`${STORE}derived/`)) {
      stored.set(url.slice(STORE.length).split("?")[0]!, Buffer.from(await (init?.body as Blob).arrayBuffer()).toString());
      return new Response(null, { status: 200 });
    }
    if (url.startsWith("https://api.deepgram.com/")) return hears();
    if (url !== CALLBACK) throw new Error(`unexpected request: ${url}`);
    const body = Buffer.from(init?.body as Uint8Array<ArrayBuffer>).toString();
    expect(body).not.toMatch(/must-not-leak/);
    // Nothing of the reference is left on this machine when the web app hears of it.
    expect(await readdir(scratch)).toEqual([]);
    events.push(JSON.parse(body) as (typeof events)[number]);
    return new Response(null, { status: 204 });
  });
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function run(changes: Record<string, unknown> = {}) {
  const [jobId, projectId, styleId] = [randomUUID(), randomUUID(), randomUUID()];
  const job = {
    jobId, kind: "reference", projectId, styleId, callbackUrl: CALLBACK, deadline: new Date(Date.now() + 90_000).toISOString(),
    source: { url: `${STORE}raw/${randomUUID()}/${styleId}.mp4?${SECRET}`, etag, bytes: source.length },
    outputUrl: `${STORE}${framesKey(projectId, jobId)}?${SECRET}`, stt: { provider: "deepgram", mode: "default" }, ...changes,
  };
  let end = (_message: string) => {};
  const done = new Promise<string>((resolve) => (end = resolve));
  const server = createWorkerServer({ env, handlers: { reference: createReferenceHandler(env) }, log: (message) => end(message) });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  stop = () => void (server.close(), server.closeAllConnections());
  const body = Buffer.from(JSON.stringify(job));
  const response = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/jobs/reference`, {
    method: "POST", headers: signedHeaders(env.WORKER_DISPATCH_KEY, { method: "POST", path: "/jobs/reference", jobId, body }), body,
  });
  expect(response.status).toBe(202);
  expect(await done).not.toMatch(/must-not-leak/);
  return job;
}

describe("the job", { timeout: 90_000 }, () => {
  it("measures the video, and stores up to 40 pictures of 960 pixels", async () => {
    const { jobId, projectId } = await run();
    expect(events).toHaveLength(1);
    const { measures, frames, transcription, type } = events[0] as unknown as { type: string; measures: unknown; frames: { ms: number; shot: number; hasCaption: boolean; said: string }[]; transcription: object };
    expect(type).toBe("succeeded");
    const read = ReferenceMeasuresSchema.parse(measures);
    expect(read).toMatchObject({ shots: 2, cutsPerMinute: 6, shotLength: { shortest: 2, longest: 8 }, picture: { width: 1_280, height: 720 } });
    // The person is there for eight of the ten seconds.
    expect(Math.abs(read.speakerAlone - 0.8)).toBeLessThan(0.11);
    expect(Math.abs(read.captions!.wordsPerLine - PER_LINE)).toBeLessThan(0.6);
    // Drawn from line 600 to about 670 of 720.
    expect(Math.abs(read.captions!.center - 88)).toBeLessThan(3);
    expect(transcription).toMatchObject({ provider: "deepgram" });

    expect(frames.length).toBeGreaterThan(8);
    expect(frames.length).toBeLessThanOrEqual(40);
    expect(new Set(frames.map(({ shot }) => shot))).toEqual(new Set([1, 2]));
    expect(frames.some(({ hasCaption }) => hasCaption)).toBe(true);
    expect(frames.map((frame) => frame.said).join(" ").trim().replace(/ +/g, " ")).toBe(said.join(" "));
    expect([...stored.keys()]).toEqual([framesKey(projectId, jobId)]);
    const { stills } = JSON.parse([...stored.values()][0]!) as { stills: string[] };
    expect(stills).toHaveLength(frames.length);
    const picture = Buffer.from(stills[0]!, "base64");
    // The start of a JPEG, then its size.
    expect(picture.subarray(0, 2).toString("hex")).toBe("ffd8");
    const size = picture.indexOf(Buffer.from([0xff, 0xc0])) + 5;
    expect([picture.readUInt16BE(size + 2), picture.readUInt16BE(size)]).toEqual([960, 540]);
  });

  it("goes on without the numbers of the captions if the speech cannot be read", async () => {
    hears = () => new Response(null, { status: 401 });
    await run();
    expect(events[0]).toMatchObject({ type: "succeeded", transcription: null, measures: { captions: null, wordsPerMinute: null, shots: 2 } });
  });

  it("refuses a file that is no video, and a key of something else", async () => {
    source = Buffer.from("not a video");
    await run();
    expect(events).toEqual([expect.objectContaining({ type: "failed", errorCode: expect.stringMatching(/^media_/) })]);
    source = await readFile(video);
    await run({ styleId: randomUUID() });
    expect(events[1]).toMatchObject({ type: "failed", errorCode: "reference_invalid_job" });
    expect(stored.size).toBe(0);
  });
});

describe("pnpm styles:reference", { timeout: 90_000 }, () => {
  it("reads what is wanted", () => {
    expect(readOptions(["paper", "a.mp4"])).toEqual({ style: "paper", video: path.resolve("a.mp4"), stt: null, write: false, store: false });
    expect(readOptions(["paper", "a.mp4", "--stt", "sarvam", "--write", "--store"])).toMatchObject({ stt: { provider: "sarvam", mode: "transcribe" }, write: true, store: true });
    for (const args of [[], ["paper"], ["../paper", "a.mp4"], ["paper", "a.mp4", "b.mp4"], ["paper", "a.mp4", "--stt", "other"]]) expect(() => readOptions(args), args.join(" ")).toThrow();
  });

  it("only prints, unless it is told to write or to store", async () => {
    const themes = path.join(folder, "styles");
    await cp(STYLE_FOLDERS, themes, { recursive: true });
    const file = path.join(themes, "paper", "measures.json");
    const puts: { url: string; body: string }[] = [];
    const tools = { env, storage: web, folder: themes, send: (async (url, init) => (puts.push({ url: String(url), body: String(init?.body) }), new Response(null, { status: 200 }))) as typeof fetch };
    const options = readOptions(["paper", video, "--stt", "deepgram"]);
    const { measures, done } = await analyze(options, tools);
    expect(done).toEqual([]);
    expect(measures.shots).toBe(2);
    expect(puts).toEqual([]);
    await expect(stat(file)).rejects.toThrow();

    await analyze({ ...options, write: true, store: true }, tools);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual(measures);
    const { styles, problems } = await readStyles(themes);
    expect(problems).toEqual([]);
    expect(styles.find(({ style }) => style.id === "paper")!.guide).toContain("## Measured in the reference");
    expect(new URL(puts[0]!.url).pathname).toBe(`/${web.R2_BUCKET}/${themeStillsKey("paper")}`);
    const { stills } = JSON.parse(puts[0]!.body) as { stills: string[] };
    expect(stills).toHaveLength(6);

    await expect(analyze({ ...options, style: "gone" }, tools)).rejects.toThrow("no style");
    await expect(analyze({ ...options, video: path.join(folder, "gone.mp4") }, tools)).rejects.toThrow("no video");
  });
});

it("does not mistake a moving pattern for captions", { timeout: 60_000 }, async () => {
  source = await readFile(await makeClip(folder, "pattern.mp4", { seconds: 9, size: "320x240", fps: 15 }));
  await run();
  expect(events[0]).toMatchObject({ type: "succeeded", measures: { captions: null, speakerAlone: 0 } });
});
