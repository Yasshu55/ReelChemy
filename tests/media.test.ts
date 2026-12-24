// Every clip flashes white and beeps at the same known moments, so the tests
// can measure whether picture and sound still line up after conversion.
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  analyzeAudio,
  mergeSilences,
  parseSilences,
} from "../workers/media-worker/src/analysis.ts";
import { createMaster } from "../workers/media-worker/src/master.ts";
import { probeMedia } from "../workers/media-worker/src/probe.ts";
import { runProcess } from "../workers/media-worker/src/process.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-media-"));
});
afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));

const { signal } = new AbortController();
const x264 = ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"];
const webm = ["-c:v", "libvpx", "-deadline", "realtime", "-c:a", "libopus"];

/** Black, except for a white flash of 0.2 s at each time. */
const flashes = (seconds: number, times: number[], size = "160x90", fps = 30) => [
  ...["-f", "lavfi", "-i"],
  `color=black:size=${size}:rate=${fps}:duration=${seconds},${times
    .map((t) => `drawbox=c=white:t=fill:enable='between(t,${t - 0.001},${t + 0.199})'`)
    .join(",")}`,
];
/** Silence, except for a tone in each [from, to) range. */
const tones = (seconds: number, ranges: [number, number][]) => [
  ...["-f", "lavfi", "-i"],
  `aevalsrc='0.5*sin(2*PI*1000*t)*(${ranges
    .map(([from, to]) => `gte(t,${from})*lt(t,${to})`)
    .join("+")})':s=48000:d=${seconds}`,
];
const beeps = (seconds: number, times: number[]) =>
  tones(
    seconds,
    times.map((t) => [t, t + 0.2]),
  );

async function convert(name: string, args: string[]) {
  const file = path.join(folder, name);
  await ffmpeg([...args, file]);
  const info = await probeMedia(mediaTools, file, { signal });
  const directory = path.join(folder, `${name}-out`);
  await mkdir(directory);
  const master = await createMaster(mediaTools, file, info, directory, {
    signal,
  });
  return { info, ...master };
}

interface Stream {
  codec_name: string;
  pix_fmt: string;
  width: number;
  height: number;
  avg_frame_rate: string;
  nb_read_packets: string;
  side_data_list?: unknown;
}
/** Describes the picture in a file, with one time per frame. */
async function inspect(file: string) {
  const output = await runProcess(
    mediaTools.FFPROBE_PATH,
    [
      ...["-v", "error", "-select_streams", "v", "-count_packets"],
      "-show_streams",
      ...["-show_entries", "packet=pts_time", "-of", "json", file],
    ],
    { timeoutMs: 20_000 },
  );
  const { streams, packets } = JSON.parse(output) as {
    streams: Stream[];
    packets: { pts_time: string }[];
  };
  return { streams, times: packets.map((packet) => Number(packet.pts_time)) };
}

/** Average brightness of each frame, optionally of one part of it. */
async function brightness(file: string, crop = "null"): Promise<number[]> {
  const output = await runProcess(
    mediaTools.FFMPEG_PATH,
    [
      ...["-v", "error", "-i", file, "-vf"],
      `${crop},signalstats,metadata=mode=print:key=lavfi.signalstats.YAVG:file=-`,
      ...["-f", "null", "-"],
    ],
    { timeoutMs: 20_000 },
  );
  return [...output.matchAll(/YAVG=([\d.]+)/g)].map((match) => Number(match[1]));
}
/** Frame numbers where the picture turns bright. */
const onsets = (levels: number[]) =>
  levels.flatMap((level, i) =>
    level > 128 && (levels[i - 1] ?? 0) <= 128 ? [i] : [],
  );

async function readWav(file: string) {
  const bytes = await readFile(file);
  const data = bytes.indexOf("data", 12, "latin1") + 8;
  const channels = bytes.readUInt16LE(22);
  const samples: number[] = [];
  for (let at = data; at < bytes.length; at += 2 * channels) {
    samples.push(bytes.readInt16LE(at));
  }
  return { channels, rate: bytes.readUInt32LE(24), samples };
}
/** Times in ms where a tone begins after at least 50 ms of quiet. */
function beepTimes({ samples, rate }: Awaited<ReturnType<typeof readWav>>) {
  const found: number[] = [];
  let quietSince = -rate;
  samples.forEach((sample, i) => {
    if (Math.abs(sample) < 1_000) return;
    if (i - quietSince > rate * 0.05) found.push((i / rate) * 1000);
    quietSince = i;
  });
  return found;
}

/** The promises every converted clip must keep. */
async function expectClean(result: Awaited<ReturnType<typeof convert>>) {
  const { info, frames, masterFile, audioFile, speechFile } = result;
  expect(frames).toBe(Math.ceil((info.durationMs * 30) / 1000));
  const { streams, times } = await inspect(masterFile);
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({
    codec_name: "h264",
    pix_fmt: "yuv420p",
    avg_frame_rate: "30/1",
    nb_read_packets: String(frames),
  });
  expect(streams[0]?.side_data_list).toBeUndefined();
  times.forEach((time, i) => expect(time).toBeCloseTo(i / 30, 4));

  const audio = await readWav(audioFile);
  expect([audio.rate, audio.channels]).toEqual([48_000, 2]);
  expect(audio.samples).toHaveLength(info.durationMs * 48);
  const speech = await readWav(speechFile);
  expect([speech.rate, speech.channels]).toEqual([16_000, 1]);
  expect(speech.samples).toHaveLength(info.durationMs * 16);
  return { stream: streams[0], audio, speech };
}

async function expectAligned(
  result: Awaited<ReturnType<typeof convert>>,
  times: number[],
) {
  const { audio, speech } = await expectClean(result);
  const seen = onsets(await brightness(result.masterFile));
  const heard = beepTimes(audio);
  const speechHeard = beepTimes(speech);
  expect(seen).toHaveLength(times.length);
  expect(heard).toHaveLength(times.length);
  times.forEach((time, i) => {
    expect(Math.abs((seen[i] ?? 0) - time * 30)).toBeLessThanOrEqual(1);
    expect(Math.abs((heard[i] ?? 0) - time * 1000)).toBeLessThan(5);
    expect(Math.abs((speechHeard[i] ?? 0) - time * 1000)).toBeLessThan(5);
  });
}

describe("master", { timeout: 60_000 }, () => {
  it("turns a rotated MOV upright", async () => {
    // White on the left. A quarter turn counterclockwise puts it at the bottom.
    const flat = path.join(folder, "flat.mp4");
    await ffmpeg([
      ...["-f", "lavfi", "-i"],
      "color=black:size=160x90:rate=30:duration=1,drawbox=w=80:c=white:t=fill",
      ...tones(1, [[0, 1]]),
      ...[...x264, "-c:a", "aac", flat],
    ]);
    const result = await convert("rotated.mov", [
      ...["-display_rotation", "90", "-i", flat, "-c", "copy"],
    ]);
    expect(Math.abs(result.info.video.rotation)).toBe(90);
    const { stream } = await expectClean(result);
    expect(stream).toMatchObject({ width: 90, height: 160 });
    const [top] = await brightness(result.masterFile, "crop=iw:ih/4:0:0");
    const [bottom] = await brightness(result.masterFile, "crop=iw:ih/4:0:ih*3/4");
    expect(top).toBeLessThan(40);
    expect(bottom).toBeGreaterThan(200);
  });

  it("stores every kind of color the same way", async () => {
    // A picture of one color, saved in each way that cameras and browsers do.
    const make = (name: string, size: string, filter: string, output: string[]) =>
      convert(name, [
        ...["-f", "lavfi", "-i", `color=0xC08040:size=${size}:rate=30:duration=0.2,format=gbrp,${filter}`],
        ...tones(0.2, [[0, 0.1]]),
        ...["-c:v", "libx264", "-preset", "ultrafast", ...output],
      ]);
    const tags = (matrix: string, range: string) => ["-colorspace", matrix, "-color_range", range];
    const clips = await Promise.all([
      make("full.mp4", "720x1280", "scale=out_color_matrix=bt601:out_range=pc,format=yuvj420p", tags("bt470bg", "pc")),
      make("hd.mp4", "720x1280", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", tags("bt709", "tv")),
      make("silent-hd.mp4", "720x1280", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=unknown", []),
      make("silent-sd.mp4", "360x640", "scale=out_color_matrix=bt601:out_range=tv,format=yuv420p,setparams=colorspace=unknown", []),
      make("hlg.mp4", "720x1280", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,zscale=matrixin=bt709:primariesin=bt709:transferin=bt709:rangein=limited:matrix=bt2020nc:primaries=bt2020:transfer=arib-std-b67:range=limited:npl=203,format=yuv420p10le", [
        ...tags("bt2020nc", "tv"), "-color_trc", "arib-std-b67", "-color_primaries", "bt2020",
      ]),
    ]);
    expect(clips.map(({ info }) => info.video.color)).toEqual(["stated", "stated", "hd", "sd", "hdr"]);
    for (const [index, { masterFile }] of clips.entries()) {
      const probed = await runProcess(
        mediaTools.FFPROBE_PATH,
        ["-v", "error", "-select_streams", "v", "-show_entries", "stream=pix_fmt,color_range,color_space,color_transfer,color_primaries", "-of", "json", masterFile],
        { timeoutMs: 10_000 },
      );
      expect(JSON.parse(probed).streams).toEqual([
        { pix_fmt: "yuv420p", color_range: "tv", color_space: "bt709", color_transfer: "bt709", color_primaries: "bt709" },
      ]);
      const pixel = path.join(folder, `color-${index}.rgb`);
      await ffmpeg(["-i", masterFile, "-frames:v", "1", "-vf", "crop=2:2,scale=1:1,format=rgb24", "-f", "rawvideo", pixel]);
      const [r = 0, g = 0, b = 0] = await readFile(pixel);
      // Fitting HDR into a normal picture changes it a little.
      const allowed = clips[index]!.info.video.color === "hdr" ? 24 : 4;
      const far = Math.max(Math.abs(r - 0xc0), Math.abs(g - 0x80), Math.abs(b - 0x40));
      expect(far, `clip ${index}: ${r}, ${g}, ${b}`).toBeLessThanOrEqual(allowed);
    }
  });

  it("gives a variable frame rate WebM constant timing", async () => {
    const times = [0.5, 1.5, 2.5];
    const result = await convert("vfr.webm", [
      ...flashes(3, times),
      ...beeps(3, times),
      // Full rate for a second, then only every third frame.
      ...["-vf", "select='lt(t,1)+not(mod(n,3))'", "-fps_mode", "vfr"],
      ...webm,
    ]);
    const { times: source } = await inspect(path.join(folder, "vfr.webm"));
    // 30 frames in the first second, then 10 in each of the other two.
    expect(source.length).toBe(50);
    await expectAligned(result, times);
  });

  it.each([24, 29.97, 60])("keeps sync at %d fps", async (fps) => {
    const times = [0.5, 2.5];
    const result = await convert(`rate-${fps}.mp4`, [
      ...flashes(3, times, "160x90", fps),
      ...beeps(3, times),
      ...[...x264, "-c:a", "aac"],
    ]);
    await expectAligned(result, times);
  });

  it.each(["mp4", "webm"])("fills a late sound track in %s", async (type) => {
    const result = await convert(`late-sound.${type}`, [
      ...flashes(3, [1, 2]),
      ...["-itsoffset", "0.7"],
      ...beeps(2, [0.3, 1.3]),
      ...(type === "webm" ? webm : [...x264, "-c:a", "aac"]),
    ]);
    await expectAligned(result, [1, 2]);
  });

  it("holds the first picture when the video starts late", async () => {
    const result = await convert("late-picture.mp4", [
      ...["-itsoffset", "0.4"],
      ...flashes(2, [0.6]),
      ...beeps(2.4, [1]),
      ...[...x264, "-c:a", "aac"],
    ]);
    expect(result.info.durationMs).toBeGreaterThan(2_390);
    await expectAligned(result, [1]);
  });

  it("covers the longer stream with a still picture or silence", async () => {
    const longSound = await convert("long-sound.mp4", [
      ...flashes(1, [0.5]),
      ...beeps(2, [0.5]),
      ...[...x264, "-c:a", "aac"],
    ]);
    expect(longSound.info.durationMs).toBeGreaterThan(1_990);
    await expectAligned(longSound, [0.5]);
    const longPicture = await convert("long-picture.mp4", [
      ...flashes(2, [0.5]),
      ...beeps(1, [0.5]),
      ...[...x264, "-c:a", "aac"],
    ]);
    expect(longPicture.info.durationMs).toBe(2_000);
    await expectAligned(longPicture, [0.5]);
  });

  it.each([
    ["2160x3840", 1080, 1920],
    ["3840x2160", 3412, 1920],
    ["720x1280", 720, 1280],
    ["91x161", 90, 160],
  ])("fits %s for a 1080x1920 export", async (size, width, height) => {
    const result = await convert(`size-${size}.mp4`, [
      ...flashes(0.2, [0], size),
      ...beeps(0.2, [0]),
      ...["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv444p"],
      ...["-c:a", "aac"],
    ]);
    const { stream } = await expectClean(result);
    expect(stream).toMatchObject({ width, height });
  });

  it("can start playing before the download ends", async () => {
    const { masterFile } = await convert("fast.mp4", [
      ...flashes(1, [0]),
      ...beeps(1, [0]),
      ...[...x264, "-c:a", "aac"],
    ]);
    // The picture file carries no sound. The editor plays the WAV instead.
    await expect(
      probeMedia(mediaTools, masterFile, { signal }),
    ).rejects.toMatchObject({ code: "no_audio" });
    const bytes = await readFile(masterFile);
    expect(bytes.indexOf("moov")).toBeLessThan(bytes.indexOf("mdat"));
  });
});

describe("pauses", { timeout: 60_000 }, () => {
  /** Converts a clip and lists its pauses, as [start, end] in ms. */
  async function pausesOf(name: string, seconds: number, ranges: [number, number][]) {
    const { info, audioFile } = await convert(name, [
      ...flashes(seconds, [0]),
      ...tones(seconds, ranges),
      ...[...x264, "-c:a", "aac"],
    ]);
    const analysis = await analyzeAudio(mediaTools, audioFile, info.durationMs, {
      signal,
    });
    expect(analysis.sourceDurationMs).toBe(info.durationMs);
    return analysis.silences.map(({ startMs, endMs }) => [startMs, endMs]);
  }

  it("finds pauses from 150 ms and closes one at the end", async () => {
    // Gaps of 80, 200 and 400 ms, then silence until the end.
    const pauses = await pausesOf("pauses.mp4", 3, [
      [0, 0.5],
      [0.58, 1],
      [1.2, 1.6],
      [2, 2.5],
    ]);
    const expected = [
      [1000, 1200],
      [1600, 2000],
      [2500, 3000],
    ];
    expect(pauses).toHaveLength(3);
    pauses.flat().forEach((edge, i) => {
      expect(Math.abs(edge - (expected.flat()[i] ?? 0))).toBeLessThan(25);
    });
    expect(pauses.at(-1)?.[1]).toBe(3000);
  });

  it("handles a clip that is all silence or all sound", async () => {
    expect(await pausesOf("silent.mp4", 1, [[2, 3]])).toEqual([[0, 1000]]);
    expect(await pausesOf("loud.mp4", 1, [[0, 1]])).toEqual([]);
  });

  it("reads the detector's output, clamped to the source", () => {
    const output = [
      "frame:0 pts:0 pts_time:0",
      "lavfi.silence_start=-0.012",
      "lavfi.silence_end=0.2504",
      "lavfi.silence_duration=0.2624",
      "lavfi.silence_start=0.9",
    ].join("\r\n");
    expect(parseSilences(output, 1_000)).toEqual([
      { startMs: 0, endMs: 250 },
      { startMs: 900, endMs: 1_000 },
    ]);
    expect(parseSilences("", 1_000)).toEqual([]);
  });

  it("sorts, joins and clamps intervals", () => {
    const raw = [
      { startMs: 500, endMs: 700 },
      { startMs: 100, endMs: 300 },
      { startMs: 250, endMs: 400 },
      { startMs: 700, endMs: 800 },
      { startMs: 900, endMs: 2_000 },
      { startMs: 1_500, endMs: 1_800 },
    ];
    expect(mergeSilences(raw, 1_000)).toEqual([
      { startMs: 100, endMs: 400 },
      { startMs: 500, endMs: 800 },
      { startMs: 900, endMs: 1_000 },
    ]);
  });
});
