// Makes the bundled sound effects from plain math, so no one else holds
// rights to them. Only needed to change a sound:
//   node scripts/make-sfx.ts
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

/** A tone whose pitch falls from `high` to `low`. */
const drop = (high: number, low: number, speed: number) => (t: number) =>
  sin(2 * PI * (low * t + ((high - low) / speed) * (1 - exp(-speed * t))));

const sounds: Record<string, [seconds: number, make: () => (t: number, seconds: number) => number]> = {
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
  // Two strokes of a felt pen.
  pen: [0.42, () => {
    const next = noise();
    let [slow, fast] = [0, 0];
    return (t) => {
      const value = next();
      fast += 0.5 * (value - fast);
      slow += 0.16 * (value - slow);
      const stroke = (from: number, length: number) => (t < from || t > from + length ? 0 : max(0, sin((PI * (t - from)) / length)) ** 0.6);
      return (fast - slow) * (stroke(0, 0.17) + 0.85 * stroke(0.2, 0.2)) * (0.75 + 0.25 * sin(2 * PI * 38 * t));
    };
  }],
  // A sheet that slides and lands.
  paper: [0.32, () => {
    const next = noise();
    let [slow, fast, low] = [0, 0, 0];
    return (t) => {
      const value = next();
      fast += 0.42 * (value - fast);
      slow += 0.05 * (value - slow);
      low += 0.03 * (value - low);
      const slide = t < 0.16 ? (t / 0.16) ** 2 * 0.6 : exp(-24 * (t - 0.16));
      return (fast - slow) * slide + (t < 0.16 ? 0 : 5 * low * exp(-38 * (t - 0.16)));
    };
  }],
  tick: [0.07, () => {
    const tone = drop(2_600, 1_500, 90);
    return (t) => tone(t) * exp(-85 * t);
  }],
  // Quick ticks that slow down and rise, like a counter that arrives.
  count: [0.85, () => {
    const beats = Array.from({ length: 13 }, (_, i) => 0.78 * (1 - (1 - i / 12) ** 1.6));
    return (t) =>
      beats.reduce((sum, at, i) => (t < at ? sum : sum + sin(2 * PI * (1_250 + 45 * i) * (t - at)) * exp(-95 * (t - at)) * (0.55 + 0.035 * i)), 0);
  }],
  rise: [1.2, () => {
    const next = noise();
    let [low, band, phase] = [0, 0, 0];
    return (t, seconds) => {
      const share = t / seconds;
      const cutoff = 2 * sin((PI * (250 + 4_200 * share ** 2)) / RATE);
      low += cutoff * band;
      band += cutoff * (next() - low - 0.35 * band);
      phase += (2 * PI * (110 + 330 * share ** 2)) / RATE;
      return (band + 0.5 * sin(phase)) * share ** 2 * (share > 0.93 ? (1 - share) / 0.07 : 1);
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
