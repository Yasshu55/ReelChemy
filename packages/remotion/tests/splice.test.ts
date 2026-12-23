import { buildSchedule } from "@reelchemy/edl";
import { describe, expect, it } from "vitest";
import {
  buildAudioTrack,
  decodeWav,
  encodeWav,
  SAMPLES_PER_FRAME,
  spliceSamples,
} from "../src/index.ts";

type Keep = [startMs: number, endMs: number];

const toKeeps = (keeps: Keep[]) =>
  keeps.map(([startMs, endMs]) => ({ id: `seg_${startMs}`, startMs, endMs }));
const splice = (source: Int16Array, keeps: Keep[], channels = 1) =>
  spliceSamples(source, channels, buildSchedule(toKeeps(keeps)));

const LEVEL = 10_000;
const constant = (ms: number, level = LEVEL) =>
  new Int16Array(ms * 48).fill(level);
/** Each sample names its own position, so a shift of one sample shows. */
const counting = (ms: number) =>
  Int16Array.from({ length: ms * 48 }, (_, i) => (i % 30_000) + 1);

/** The specified fade, written out separately from the code under test. */
const faded = (level: number, distance: number, ramp: number) =>
  Math.round(level * (0.5 - 0.5 * Math.cos((Math.PI * distance) / ramp)));

describe("without a cut", () => {
  it("returns every sample unchanged, including the first and last", () => {
    const source = counting(1_000);
    expect(splice(source, [[0, 1_000]])).toEqual(source);
  });

  it("does not fade between keeps that touch", () => {
    const source = counting(1_000);
    for (const at of [500, 510, 33]) {
      expect(splice(source, [[0, at], [at, 1_000]])).toEqual(source);
    }
  });

  it("does not fade the start or end of a trimmed clip", () => {
    const source = counting(1_000);
    expect(splice(source, [[100, 900]])).toEqual(source.slice(4_800, 43_200));
  });
});

describe("joins", () => {
  // 500 and 1000 ms are both exact frame starts.
  const output = splice(constant(2_000), [[0, 500], [1_000, 2_000]]);
  const join = 500 * 48;

  it("meets at zero, with 240 samples of half-cosine on each side", () => {
    expect(output).toHaveLength(1_500 * 48);
    expect([output[join - 1], output[join]]).toEqual([0, 0]);
    for (let distance = 0; distance < 240; distance++) {
      expect(output[join - 1 - distance]).toBe(faded(LEVEL, distance, 240));
      expect(output[join + distance]).toBe(faded(LEVEL, distance, 240));
    }
    expect(faded(LEVEL, 120, 240)).toBe(LEVEL / 2);
  });

  it("leaves a constant tone alone everywhere else", () => {
    const changed = [...output.keys()].filter((i) => output[i] !== LEVEL);
    expect(changed.every((i) => i >= join - 240 && i < join + 240)).toBe(true);
    // Nothing gets louder, and no step is larger than the fade's steepest one.
    let step = 0;
    for (let i = 1; i < output.length; i++) {
      expect(output[i]).toBeLessThanOrEqual(LEVEL);
      step = Math.max(step, Math.abs((output[i] ?? 0) - (output[i - 1] ?? 0)));
    }
    expect(step).toBeLessThanOrEqual(Math.ceil((LEVEL * Math.PI) / 2 / 240));
  });

  it("treats negative samples and each channel alike", () => {
    const stereo = new Int16Array(2_000 * 48 * 2);
    for (let i = 0; i < stereo.length; i += 2) {
      stereo[i] = LEVEL;
      stereo[i + 1] = -2_000;
    }
    const both = splice(stereo, [[0, 500], [1_000, 2_000]], 2);
    expect(both).toHaveLength(output.length * 2);
    for (let i = join - 300; i < join + 300; i++) {
      expect(both[i * 2]).toBe(output[i]);
      const distance = i < join ? join - 1 - i : i - join;
      const right = distance < 240 ? faded(-2_000, distance, 240) : -2_000;
      expect(Math.abs((both[i * 2 + 1] ?? 0) - right)).toBeLessThanOrEqual(1);
    }
  });
});

describe("excluded samples", () => {
  it("silences removed sound inside a kept frame", () => {
    // 510 ms lies in the frame from 500 to 533.3 ms, which stays visible.
    const output = splice(counting(2_000), [[0, 510], [1_000, 2_000]]);
    const frameEnd = 16 * SAMPLES_PER_FRAME;
    expect(output[510 * 48 - 241]).toBe(counting(2_000)[510 * 48 - 241]);
    expect(output[510 * 48 - 1]).toBe(0);
    expect(output.slice(510 * 48, frameEnd).every((s) => s === 0)).toBe(true);
    // The next part starts on time, at the frame that shows it.
    expect(output[frameEnd + 240]).toBe(counting(2_000)[1_000 * 48 + 240]);
  });

  it("silences a cut that is too short to remove a frame", () => {
    // No frame starts between 505 and 525 ms, so the picture never jumps.
    const source = constant(1_000);
    const output = splice(source, [[0, 505], [525, 1_000]]);
    expect(output).toHaveLength(source.length);
    const silent = [...output.keys()].filter((i) => output[i] === 0);
    expect(silent.length).toBeGreaterThanOrEqual(20 * 48);
    expect(output.slice(505 * 48, 525 * 48).every((s) => s === 0)).toBe(true);
    expect(output[505 * 48 - 241]).toBe(LEVEL);
    expect(output[525 * 48 + 240]).toBe(LEVEL);
  });

  it("never plays a removed sample", () => {
    // Kept sound is quiet, removed sound is loud.
    const source = constant(3_000, 9_999);
    const keeps: Keep[] = [[17, 401], [622, 655], [700, 1_333], [2_001, 2_968]];
    for (const [startMs, endMs] of keeps) {
      source.fill(100, startMs * 48, endMs * 48);
    }
    const output = splice(source, keeps);
    expect(Math.max(...new Set(output))).toBe(100);
  });

  it("pads a source that ends early with silence", () => {
    // 1001 ms needs 31 frames, which last 1033.3 ms.
    const output = splice(constant(1_001), [[0, 1_001]]);
    expect(output).toHaveLength(31 * SAMPLES_PER_FRAME);
    expect(output[1_001 * 48 - 1]).toBe(LEVEL);
    expect(output.slice(1_001 * 48).every((s) => s === 0)).toBe(true);
    // The same when the file is shorter than the edit says.
    const short = splice(constant(500), [[0, 1_000]]);
    expect(short).toHaveLength(48_000);
    expect(short.slice(24_000).every((s) => s === 0)).toBe(true);
  });
});

describe("very short parts", () => {
  it("splits a part shorter than two fades in half", () => {
    // 5 ms is 240 samples, so each fade gets 120.
    const output = splice(constant(1_000), [[0, 100], [500, 505], [900, 1_000]]);
    const start = 3 * SAMPLES_PER_FRAME;
    for (let distance = 0; distance < 120; distance++) {
      const level = faded(LEVEL, distance, 120);
      expect(output[start + distance]).toBe(level);
      expect(output[start + 239 - distance]).toBe(level);
    }
    expect(
      output.slice(start + 240, start + SAMPLES_PER_FRAME).every((s) => s === 0),
    ).toBe(true);
  });

  it("silences a part that holds a single sample", () => {
    const tiny = (samples: number) =>
      spliceSamples(new Int16Array(4_800).fill(LEVEL), 1, {
        durationInFrames: 3,
        ranges: [0, 1, 2].map((frame) => ({
          sourceStartFrame: frame,
          sourceEndFrame: frame + 1,
          outputStartFrame: frame,
          keeps: [
            {
              id: String(frame),
              startMs: (frame * 100) / 3,
              endMs: (frame * 100) / 3 + samples / 48,
            },
          ],
        })),
      }).slice(1_600, 3_200);
    expect(Math.max(...tiny(1))).toBe(0);
    expect(Math.max(...tiny(2))).toBe(0);
  });

  it("drops a part without a frame, as the picture does", () => {
    const source = counting(1_000);
    // No frame starts between 501 and 530 ms.
    expect(splice(source, [[0, 100], [501, 530], [900, 1_000]])).toEqual(
      splice(source, [[0, 100], [900, 1_000]]),
    );
    expect(splice(source, [[501, 530]])).toHaveLength(0);
  });
});

it("keeps exactly 1600 samples per frame through 100 joins", () => {
  expect(SAMPLES_PER_FRAME).toBe(1_600);
  const source = counting(60_000);
  const keeps = Array.from({ length: 101 }, (_, i): Keep => [
    i * 590 + (i % 7),
    i * 590 + 311 + (i % 13),
  ]);
  const schedule = buildSchedule(toKeeps(keeps));
  expect(schedule.ranges).toHaveLength(101);
  const output = spliceSamples(source, 1, schedule);
  expect(output).toHaveLength(schedule.durationInFrames * 1_600);
  // The middle of every part sits exactly where its picture does.
  for (const range of schedule.ranges) {
    const middle = Math.floor((range.sourceEndFrame - range.sourceStartFrame) / 2);
    const from = (range.sourceStartFrame + middle) * 1_600;
    const to = (range.outputStartFrame + middle) * 1_600;
    expect(output[to]).toBe(source[from]);
  }
});

describe("WAV files", () => {
  const wav = { channels: 2, samples: counting(100) };
  /** Adds a chunk with an odd length before the samples, as tools may. */
  const withChunk = (bytes: Uint8Array) =>
    new Uint8Array([
      ...bytes.slice(0, 36),
      ...[..."LIST"].map((letter) => letter.charCodeAt(0)),
      ...[3, 0, 0, 0, 1, 2, 3, 0],
      ...bytes.slice(36),
    ]);

  it("reads back what it writes, wherever the bytes start", () => {
    const bytes = encodeWav(wav);
    expect(decodeWav(bytes)).toEqual(wav);
    expect(decodeWav(withChunk(bytes))).toEqual(wav);
    // Reading a file in Node gives a Buffer, whose slice does not copy.
    expect(decodeWav(Buffer.from(bytes))).toEqual(wav);
    const shifted = new Uint8Array(bytes.length + 1);
    shifted.set(bytes, 1);
    expect(decodeWav(shifted.subarray(1))).toEqual(wav);
  });

  it("makes one track, the same every time, and leaves the source alone", () => {
    const source = encodeWav({ channels: 2, samples: constant(2_000) });
    const before = source.slice();
    const keeps = toKeeps([[0, 300], [600, 1_000]]);
    const track = buildAudioTrack(source, keeps);
    expect(source).toEqual(before);
    expect(buildAudioTrack(source, keeps)).toEqual(track);
    const { channels, samples } = decodeWav(track);
    expect(channels).toBe(2);
    expect(samples).toHaveLength(21 * 1_600 * 2);
  });

  it("refuses other formats and damaged files", () => {
    const change = (offset: number, value: number) => {
      const bytes = encodeWav(wav);
      bytes[offset] = value;
      return bytes;
    };
    const bad = [
      new Uint8Array(0),
      new Uint8Array(100),
      change(20, 3), // floating point
      change(22, 0), // no channels
      change(24, 0), // another sample rate
      change(34, 24), // 24-bit
      encodeWav(wav).slice(0, -1),
      encodeWav(wav).slice(0, 36),
    ];
    for (const bytes of bad) expect(() => decodeWav(bytes)).toThrow(/WAV/);
  });
});
