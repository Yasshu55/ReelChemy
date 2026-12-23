// Makes the four bundled sound effects from plain math, so no one else holds
// rights to them. Only needed to change a sound:
//   node scripts/make-sfx.mjs
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { encodeWav } from "../packages/remotion/src/audio-track.ts";

const RATE = 48_000;
const PEAK = 0.7;
const folder = path.resolve(import.meta.dirname, "../packages/remotion/public/sfx");
const { sin, exp, PI, abs, max, round } = Math;

/** The same noise on every run. */
function noise() {
  let state = 1;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state / 2_147_483_647) * 2 - 1;
  };
}

/** A tone whose pitch falls from `high` to `low`. @param {number} high @param {number} low @param {number} speed */
const drop = (high, low, speed) => (/** @type {number} */ t) =>
  sin(2 * PI * (low * t + ((high - low) / speed) * (1 - exp(-speed * t))));

/** @type {Record<string, [seconds: number, make: () => (t: number, seconds: number) => number]>} */
const sounds = {
  whoosh: [0.5, () => {
    const next = noise();
    let low = 0;
    let band = 0;
    // A filter that sweeps up and back down over noise.
    return (t, seconds) => {
      const shape = sin((PI * t) / seconds);
      const cutoff = 2 * sin((PI * (300 + 3_500 * shape ** 2)) / RATE);
      low += cutoff * band;
      band += cutoff * (next() - low - 0.6 * band);
      return band * shape ** 2;
    };
  }],
  pop: [0.14, () => {
    const tone = drop(1_100, 320, 45);
    return (t) => tone(t) * exp(-32 * t);
  }],
  ding: [1.1, () => (t) =>
    [[1, 1, 4], [2.76, 0.45, 7], [5.4, 0.2, 12]].reduce(
      (sum, [ratio = 0, level = 0, decay = 0]) =>
        sum + level * sin(2 * PI * 1_318.5 * ratio * t) * exp(-decay * t),
      0,
    )],
  thud: [0.35, () => {
    const tone = drop(170, 48, 28);
    const next = noise();
    let soft = 0;
    return (t) => {
      soft += 0.08 * (next() - soft);
      return tone(t) * exp(-11 * t) + 2 * soft * exp(-60 * t);
    };
  }],
};

for (const [name, [seconds, make]] of Object.entries(sounds)) {
  const sampleAt = make();
  const length = round(seconds * RATE);
  // Two milliseconds in and ten out, so neither end clicks.
  const values = Array.from({ length }, (_, i) =>
    sampleAt(i / RATE, seconds) * Math.min(1, i / 96, (length - 1 - i) / 480),
  );
  const loudest = values.reduce((top, value) => max(top, abs(value)), 0);
  // The same in both channels. Remotion plays a file with one channel 3 dB
  // quieter in an export than a browser does.
  const samples = Int16Array.from({ length: length * 2 }, (_, i) =>
    round(((values[i >> 1] ?? 0) / loudest) * PEAK * 32_767),
  );
  await writeFile(path.join(folder, `${name}.wav`), encodeWav({ channels: 2, samples }));
}
