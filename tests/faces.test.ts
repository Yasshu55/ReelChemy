// Finds shots and faces. SPEC.md §7.1. No recording of a person is stored here,
// so the network is compared with numbers from ONNX Runtime 1.23.2.
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SeenShotsSchema } from "../packages/edl/src/index.ts";
import { detectFaces, overlap } from "../workers/media-worker/src/faces/detect.ts";
import { findPeople } from "../workers/media-worker/src/faces/index.ts";
import { run } from "../workers/media-worker/src/faces/network.ts";
import { readGraph } from "../workers/media-worker/src/faces/onnx.ts";
import { findShots, type Sample, type SeenFace, sureCuts } from "../workers/media-worker/src/faces/shots.ts";
import { ProcessError, runProcess } from "../workers/media-worker/src/process.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";

describe("the network", () => {
  it("gives the same numbers as the reference", { timeout: 60_000 }, async () => {
    const size = 640;
    const data = Float32Array.from({ length: size * size * 3 }, (_, i) => (i * 7_919) % 251);
    const expected: Record<string, [first: number, middle: number, last: number, mean: number]> = {
      cls_8: [0.57973, 0.56437, 0.48181, 0.43272],
      cls_16: [0.53093, 0.47104, 0.48213, 0.48085],
      cls_32: [0.56534, 0.63827, 0.55554, 0.68538],
      obj_32: [0.00001, 0.00018, 0.0001, 0.0016],
      bbox_8: [0.44237, 0.37366, 0.79021, 0.81795],
      bbox_16: [0.47985, 0.47137, -0.13798, 0.333],
      bbox_32: [1.16691, 0.75703, 1.34665, 1.60309],
    };
    const graph = readGraph(await readFile(new URL("../workers/media-worker/models/yunet.onnx", import.meta.url)));
    const found = run(graph, { width: size, height: size, channels: 3, data }, new Set(Object.keys(expected)));
    for (const [name, values] of Object.entries(expected)) {
      const { data: output } = found.get(name)!;
      const mean = output.reduce((sum, value) => sum + Math.abs(value), 0) / output.length;
      [output[0]!, output[Math.floor(output.length / 2) + 1]!, output.at(-1)!, mean].forEach((value, i) => expect(value, name).toBeCloseTo(values[i]!, 4));
    }
  });

  it("refuses a picture of another size, and a damaged model", () => {
    expect(() => detectFaces(new Uint8Array(30), 64, 64, 0.5)).toThrow("wrong size");
    expect(() => readGraph(new Uint8Array([255, 255]))).toThrow("damaged");
  });
});

const face = (x: number, y = 25, width = 12, height = 24): SeenFace => ({ x, y, width, height });
/** A sample every ten frames. */
const film = (frames: number, facesAt: (frame: number) => SeenFace[]): Sample[] =>
  Array.from({ length: Math.ceil(frames / 10) }, (_, i) => ({ frame: i * 10, faces: facesAt(i * 10) }));
const still = (frames: number, peaks: Record<number, number> = {}) => Array.from({ length: frames }, (_, i) => peaks[i] ?? 0.005);
const holds = (whole: SeenFace, one: SeenFace) =>
  whole.x <= one.x + 0.06 && whole.y <= one.y + 0.06 && whole.x + whole.width >= one.x + one.width - 0.06 && whole.y + whole.height >= one.y + one.height - 0.06;

describe("shots", () => {
  it("covers all places of a face, from the left to the right", () => {
    const at = (frame: number) => [face(70 + Math.sin(frame / 20)), face(14, 25 + Math.cos(frame / 15))];
    const shots = findShots(still(300), film(300, at), 300, 10_000);
    expect(shots).toMatchObject([{ startMs: 0, endMs: 10_000 }]);
    expect(shots[0]!.faces).toHaveLength(2);
    expect(shots[0]!.faces[0]!.x).toBeLessThan(shots[0]!.faces[1]!.x);
    for (let frame = 0; frame < 300; frame += 10) {
      const [right, left] = at(frame);
      expect(holds(shots[0]!.faces[0]!, left!) && holds(shots[0]!.faces[1]!, right!)).toBe(true);
    }
  });

  it("begins at the exact frame of a cut, also if only the faces show it", () => {
    const at = (frame: number) => (frame < 103 ? [face(20)] : frame < 205 ? [face(20), face(70)] : [face(42, 20, 18, 38)]);
    const shots = findShots(still(300, { 103: 0.5, 205: 0.05 }), film(300, at), 300, 10_000);
    expect(shots.map(({ startMs, faces }) => [Math.ceil((startMs * 30) / 1_000), faces.length])).toEqual([[0, 1], [103, 2], [205, 1]]);
    expect(SeenShotsSchema.parse(shots)).toEqual(shots);
    expect(sureCuts([0.9, 0, 0.5, 0.6, 0, 0, 0.4])).toEqual([2, 6]);
  });

  it("does not take a flash or a turned head for a cut", () => {
    const at = (frame: number) => (frame === 100 ? [] : [face(40)]);
    expect(findShots(still(300, { 98: 0.6, 104: 0.6 }), film(300, at), 300, 10_000)).toMatchObject([{ startMs: 0, endMs: 10_000, faces: [{}] }]);
  });

  it("leaves out what is there for a moment, and faces in the background", () => {
    const at = (frame: number) => [face(40), face(80, 40, 3, 6), ...(frame === 100 ? [face(5)] : [])];
    expect(findShots(still(300), film(300, at), 300, 10_000)[0]!.faces).toHaveLength(1);
  });

  it("follows someone who walks through the picture, without a gap", () => {
    const at = (frame: number) => [face(5 + frame / 5)];
    const shots = findShots(still(300), film(300, at), 300, 10_000);
    expect(shots.length).toBeGreaterThan(2);
    for (let frame = 0; frame < 290; frame += 1) {
      const shot = shots.findLast(({ startMs }) => Math.ceil((startMs * 30) / 1_000) <= frame)!;
      expect(holds(shot.faces[0]!, at(frame)[0]!), String(frame)).toBe(true);
    }
  });

  it("knows how much two boxes share", () => {
    expect(overlap(face(0), face(0))).toBe(1);
    expect(overlap(face(0), face(50))).toBe(0);
  });
});

describe("a video", { timeout: 60_000 }, () => {
  let folder: string;
  let master: { masterFile: string; frames: number; picture: { width: number; height: number } };
  const signal = new AbortController().signal;
  beforeAll(async () => {
    folder = await mkdtemp(path.join(os.tmpdir(), "faces-"));
    const masterFile = path.join(folder, "master.mp4");
    await ffmpeg([
      ...["-f", "lavfi", "-i", "color=c=navy:s=640x360:r=30:d=1.1", "-f", "lavfi", "-i", "color=c=white:s=640x360:r=30:d=0.9"],
      ...["-filter_complex", "[0][1]concat=n=2", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", masterFile],
    ]);
    master = { masterFile, frames: 60, picture: { width: 640, height: 360 } };
  });
  afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

  it("without people is one shot without faces", async () => {
    // The cut stays out of it, because the picture is shown whole on both sides.
    expect(await findPeople(mediaTools, master, 2_000, { signal })).toEqual([{ startMs: 0, endMs: 2_000, faces: [] }]);
  });

  it("ends at once when the job does", async () => {
    const stop = new AbortController();
    const looking = findPeople(mediaTools, master, 2_000, { signal: stop.signal });
    stop.abort();
    await expect(looking).rejects.toMatchObject({ code: "aborted" });
  });

  it("is read piece by piece, no faster than it is used", async () => {
    let [bytes, busy] = [0, 0];
    const args = ["-v", "error", "-i", master.masterFile, "-f", "rawvideo", "-pix_fmt", "gray", "-"];
    await runProcess(mediaTools.FFMPEG_PATH, args, {
      timeoutMs: 20_000,
      onOutput: async (chunk) => {
        busy += 1;
        expect(busy).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 1));
        bytes += chunk.length;
        busy -= 1;
      },
    });
    expect(bytes).toBe(640 * 360 * 60);
    const failing = runProcess(mediaTools.FFMPEG_PATH, args, { timeoutMs: 20_000, onOutput: () => Promise.reject(new Error("full")) });
    await expect(failing).rejects.toBeInstanceOf(ProcessError);
  });
});
