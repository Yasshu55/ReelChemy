// Finds the outline of the people. SPEC.md §7.7. No recording of a person is
// stored here, so somebody is drawn, whom the network recognizes as well.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cutoutKey as webCutoutKey } from "../apps/web/src/lib/cutouts.ts";
import { type CutoutPart, uncovered } from "../packages/edl/src/index.ts";
import { cutOut, judge, regionOf } from "../workers/media-worker/src/cutout/index.ts";
import { createCutoutHandler, type CutoutEvent, cutoutKey } from "../workers/media-worker/src/cutout/job.ts";
import { fit, guess, type Picture, SIDE } from "../workers/media-worker/src/cutout/matte.ts";
import { readModel } from "../workers/media-worker/src/cutout/tflite.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { ProcessError } from "../workers/media-worker/src/process.ts";
import type { Job } from "../workers/media-worker/src/run.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { draw, FACE, filmOf, SIZE } from "./fixtures/drawn-person.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";

const region = regionOf({ faces: [FACE] }, SIZE)!;

describe("an outline", () => {
  const picture = draw();
  const guessed = guess(picture, region);

  it("holds the head and nothing of the wall, with its edge on the edge of the hair", () => {
    const outline = fit(picture, region, guessed);
    const at = (x: number, y: number) => outline[y * SIZE.width + x]!;
    for (const [x, y] of [[320, 150], [320, 70], [285, 130], [355, 130]] as const) expect(at(x, y), `${x},${y}`).toBeGreaterThan(200);
    for (const [x, y] of [[60, 60], [560, 60], [320, 30], [100, 300]] as const) expect(at(x, y), `${x},${y}`).toBe(0);
    // The hair begins at x = 264 here.
    expect(at(254, 135)).toBeLessThan(60);
    expect(at(274, 135)).toBeGreaterThan(200);
  });

  it("is judged by the head, and says where that is", () => {
    const { face, doubt, heads } = judge(guessed, region, [FACE], SIZE);
    expect(face).toBeGreaterThan(0.95);
    expect(doubt).toBeLessThan(0.2);
    const [head] = heads;
    // From the end of the hair at y = 63, x = 264 to 376. One step is 2.5 pixels wide.
    expect((head!.top / SIDE) * SIZE.height).toBeCloseTo(63, -1);
    expect(Math.abs((head!.left / SIDE) * SIZE.width - 268)).toBeLessThan(12);
    expect(Math.abs((head!.right / SIDE) * SIZE.width - 372)).toBeLessThan(12);
    expect(judge(guess(draw(false), region), region, [FACE], SIZE).face).toBeLessThan(0.2);
  });

  it("looks at everybody in a shot, and at nothing without faces", () => {
    expect(regionOf({ faces: [] }, SIZE)).toBeNull();
    const two = regionOf({ faces: [{ x: 10, y: 40, width: 5, height: 10 }, { x: 60, y: 30, width: 5, height: 10 }] }, SIZE)!;
    expect(two.x).toBe(0);
    expect(two.x + two.width).toBeGreaterThanOrEqual(0.8 * SIZE.width);
    expect(two.y + two.height).toBe(SIZE.height);
    expect(two.y).toBeLessThan(0.25 * SIZE.height);
  });

  it("needs a whole model", () => {
    expect(() => readModel(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow();
  });
});

describe("a video", { timeout: 60_000 }, () => {
  let folder: string;
  let masterFile: string;
  const { signal } = new AbortController();
  /** One second with somebody, then one with only the wall. */
  const views = [{ startMs: 0, endMs: 1_000, faces: [FACE] }, { startMs: 1_000, endMs: 2_000, faces: [FACE] }];
  const frameOf = async (file: string, frame: number) => {
    const output = path.join(folder, `${randomUUID()}.gray`);
    await ffmpeg(["-i", file, "-vf", `select=eq(n\\,${frame})`, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", output]);
    const pixels = await readFile(output);
    return (x: number, y: number) => pixels[y * SIZE.width + x]!;
  };

  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "cutout-"));
    masterFile = path.join(folder, "master.mp4");
    await filmOf([...Array<Picture>(30).fill(draw()), ...Array<Picture>(30).fill(draw(false))], masterFile);
  }, 30_000);
  afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it("gets one outline for all stretches, frame by frame, and each shot is judged alone", async () => {
    const stretches = [{ startFrame: 5, endFrame: 12 }, { startFrame: 24, endFrame: 40 }];
    const cutout = await cutOut(mediaTools, { masterFile, picture: SIZE }, { stretches, views }, folder, { signal });
    expect(cutout!.parts).toMatchObject([
      { startFrame: 5, endFrame: 12, offset: 0, isGood: true, heads: [{}] },
      { startFrame: 24, endFrame: 30, offset: 7, isGood: true, heads: [{}] },
      { startFrame: 30, endFrame: 40, offset: 13, isGood: false, heads: [] },
    ]);
    expect(uncovered(stretches, cutout!.parts)).toEqual([]);
    const [head] = cutout!.parts[0]!.heads;
    expect(head!.y).toBeLessThan(FACE.y);
    expect(head!.y).toBeGreaterThan(12);
    expect(head!.y + head!.height).toBeCloseTo(FACE.y + FACE.height, 1);
    // The last frame with somebody, and the first without.
    const [last, empty] = await Promise.all([frameOf(cutout!.file, 12), frameOf(cutout!.file, 13)]);
    expect(last(320, 150)).toBeGreaterThan(200);
    expect(last(60, 60)).toBeLessThan(25);
    expect(empty(320, 150)).toBeLessThan(60);
  });

  it("has nothing to find without faces, and ends at once when the job does", async () => {
    const nobody = views.map((view) => ({ ...view, faces: [] }));
    const stretches = [{ startFrame: 0, endFrame: 30 }];
    expect(await cutOut(mediaTools, { masterFile, picture: SIZE }, { stretches, views: nobody }, folder, { signal })).toBeNull();
    const stop = new AbortController();
    const work = cutOut(mediaTools, { masterFile, picture: SIZE }, { stretches, views }, folder, { signal: stop.signal });
    stop.abort();
    await expect(work).rejects.toThrow();
  });

  it("does not wait forever when a later frame is faster than an earlier one", async () => {
    // Every start has cold threads, which are the slowest at the first frames.
    for (const startFrame of [5, 6, 7, 8]) {
      const stretches = [{ startFrame, endFrame: startFrame + 7 }];
      const cutout = await cutOut(mediaTools, { masterFile, picture: SIZE }, { stretches, views }, folder, { signal: AbortSignal.timeout(20_000) });
      expect(cutout!.parts).toMatchObject([{ isGood: true }]);
    }
  });

  it("refuses frames that the video does not have", async () => {
    const work = cutOut(mediaTools, { masterFile, picture: SIZE }, { stretches: [{ startFrame: 50, endFrame: 80 }], views }, folder, { signal });
    await expect(work).rejects.toThrow(ProcessError);
  });

  it("is made by a job, stored once, and reported", async () => {
    const web = fakeEnv();
    const env = parseWorkerEnv({ ...web, ...mediaTools } as unknown as Record<string, string>);
    const [jobId, projectId] = [randomUUID(), randomUUID()];
    expect(cutoutKey(projectId, jobId)).toBe(webCutoutKey(projectId, jobId));
    const store = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}`;
    const master = await readFile(masterFile);
    const uploads: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const { method = "GET" } = init ?? {};
      const url = String(input);
      if (method === "GET") return new Response(new Uint8Array(master), { headers: { "content-length": String(master.length) } });
      uploads.push(url);
      if (init?.body) await new Response(init.body).arrayBuffer();
      return new Response(null, { status: 200, headers: { etag: '"x"' } });
    });
    const events: CutoutEvent[] = [];
    const job = {
      jobId, projectId, kind: "cutout", masterUrl: `${store}/derived/${projectId}/m/master.mp4`, picture: SIZE,
      views: views.map((view, index) => ({ id: `view_${index}`, show: "all", ...view })),
      stretches: [{ startFrame: 0, endFrame: 10 }], outputUrl: `${store}/${cutoutKey(projectId, jobId)}`,
    };
    const run = (changes: object) =>
      createCutoutHandler(env)({ ...job, ...changes } as unknown as Job, { signal, send: async (event: unknown) => void events.push(event as CutoutEvent) } as never);
    try {
      await run({});
      const parts: CutoutPart[] = [{ startFrame: 0, endFrame: 10, offset: 0, isGood: true, heads: [expect.anything() as never] }];
      expect(events).toMatchObject([{ type: "succeeded", outputKey: cutoutKey(projectId, jobId), parts }]);
      expect(uploads).toContain(job.outputUrl);
      await expect(run({ stretches: [{ startFrame: 9, endFrame: 9 }] })).rejects.toThrow();
      await expect(run({ stretches: [{ startFrame: 0, endFrame: 99_999 }] })).rejects.toThrow();
      await expect(run({ masterUrl: "https://example.com/other.mp4" })).rejects.toThrow();
      expect(events.slice(1)).toMatchObject([{ type: "failed", errorCode: "cutout_invalid_job" }, { type: "failed", errorCode: "cutout_invalid_job" }, { type: "failed" }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("the model comes with its license", async () => {
  const models = path.join(import.meta.dirname, "../workers/media-worker/models");
  expect((await stat(path.join(models, "selfie_segmenter.tflite"))).size).toBe(249_537);
  expect(await readFile(path.join(models, "NOTICE.md"), "utf8")).toMatch(/selfie_segmenter\.tflite[\s\S]*Apache License, Version 2\.0/);
});
