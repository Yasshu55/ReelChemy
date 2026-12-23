import { FPS, type Schedule } from "@reelchemy/edl";

/*
 * The one way to cut sound (SPEC.md §7.4). The browser and the worker both run
 * this function, so a preview and its export have the same samples.
 */

export const SAMPLE_RATE = 48_000;
export const SAMPLES_PER_FRAME = SAMPLE_RATE / FPS;
const SAMPLES_PER_MS = SAMPLE_RATE / 1_000;
/** 5 ms. Long enough to avoid a click, too short to hear as a fade. */
const MAX_RAMP_SAMPLES = 240;

/** Kept sound without a gap. Positions count samples per channel. */
interface Span {
  sourceStart: number;
  sourceEnd: number;
  outputStart: number;
}

function toSpans(schedule: Schedule): Span[] {
  const spans: Span[] = [];
  for (const range of schedule.ranges) {
    const rangeStart = range.sourceStartFrame * SAMPLES_PER_FRAME;
    const shift = range.outputStartFrame * SAMPLES_PER_FRAME - rangeStart;
    for (const keep of range.keeps) {
      // A keep can begin before its first whole frame. Its end never passes
      // the range, because the range includes every frame the keep touches.
      const sourceStart = Math.max(keep.startMs * SAMPLES_PER_MS, rangeStart);
      const sourceEnd = keep.endMs * SAMPLES_PER_MS;
      const previous = spans.at(-1);
      // Keeps that touch are not a join, so nothing is faded between them.
      if (previous?.sourceEnd === sourceStart) previous.sourceEnd = sourceEnd;
      else spans.push({ sourceStart, sourceEnd, outputStart: sourceStart + shift });
    }
  }
  return spans;
}

/** Half-cosine gain at a distance from a join. Zero at the join itself. */
function rampGain(distance: number, rampSamples: number): number {
  return distance >= rampSamples
    ? 1
    : (1 - Math.cos((Math.PI * distance) / rampSamples)) / 2;
}

/**
 * Cuts 48 kHz sound to the schedule. Every output frame gets exactly 1600
 * samples per channel, so sound and picture cannot drift apart.
 *
 * Removed sound that shares a frame with kept sound becomes silence, and so
 * does anything past the end of the source. Both sides of each join fade to
 * zero. The start and end of the whole output are not joins.
 *
 * @param source interleaved samples
 */
export function spliceSamples(
  source: Int16Array,
  channels: number,
  schedule: Schedule,
): Int16Array<ArrayBuffer> {
  const output = new Int16Array(
    schedule.durationInFrames * SAMPLES_PER_FRAME * channels,
  );
  const spans = toSpans(schedule);
  spans.forEach(({ sourceStart, sourceEnd, outputStart }, index) => {
    output.set(
      source.subarray(sourceStart * channels, sourceEnd * channels),
      outputStart * channels,
    );

    const length = sourceEnd - sourceStart;
    // A single sample is all edge, so its ramp still needs a length of one.
    const ramp = Math.max(1, Math.min(MAX_RAMP_SAMPLES, Math.floor(length / 2)));
    const fade = (position: number, distance: number) => {
      const gain = rampGain(distance, ramp);
      const first = (outputStart + position) * channels;
      for (let i = first; i < first + channels; i++) {
        output[i] = Math.round((output[i] ?? 0) * gain);
      }
    };
    for (let distance = 0; distance < ramp; distance++) {
      if (index > 0) fade(distance, distance);
      if (index < spans.length - 1) fade(length - 1 - distance, distance);
    }
  });
  return output;
}
