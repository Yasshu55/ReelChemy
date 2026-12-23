import { buildSchedule, type KeepSegment } from "@reelchemy/edl";
import { SAMPLE_RATE, spliceSamples } from "./splice.ts";

const HEADER_BYTES = 44;
const PCM = 1;
const BYTES_PER_SAMPLE = 2;

interface Wav {
  channels: number;
  /** Interleaved. */
  samples: Int16Array;
}

function readTag(view: DataView, offset: number): string {
  return String.fromCharCode(
    ...[0, 1, 2, 3].map((i) => view.getUint8(offset + i)),
  );
}

/**
 * Reads the audio.wav made at ingest: 48 kHz, 16-bit PCM. Throws on any other
 * format, because playing it at the wrong speed would be worse.
 */
export function decodeWav(bytes: Uint8Array): Wav {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    bytes.byteLength < 12 ||
    readTag(view, 0) !== "RIFF" ||
    readTag(view, 8) !== "WAVE"
  ) {
    throw new Error("not a WAV file");
  }
  let channels = 0;
  // Other chunks, such as FFmpeg's metadata, may come before the samples.
  for (let offset = 12; offset + 8 <= bytes.byteLength; ) {
    const tag = readTag(view, offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    if (start + size > bytes.byteLength) throw new Error("incomplete WAV file");
    if (tag === "fmt " && size >= 16) {
      channels = view.getUint16(start + 2, true);
      if (
        view.getUint16(start, true) !== PCM ||
        view.getUint32(start + 4, true) !== SAMPLE_RATE ||
        view.getUint16(start + 14, true) !== BYTES_PER_SAMPLE * 8 ||
        channels < 1
      ) {
        throw new Error("unsupported WAV format");
      }
    } else if (tag === "data") {
      if (channels === 0 || size % (channels * BYTES_PER_SAMPLE) !== 0) {
        throw new Error("unsupported WAV format");
      }
      // Copies, because a view of 16-bit samples needs an even offset. Not with
      // slice, which on a Node Buffer returns a view of the whole file. Every
      // platform this runs on stores numbers in the WAV byte order.
      const copy = new Uint8Array(bytes.subarray(start, start + size));
      const samples = new Int16Array(copy.buffer);
      return { channels, samples };
    }
    // Chunks are padded to an even length.
    offset = start + size + (size % 2);
  }
  throw new Error("WAV file has no samples");
}

export function encodeWav({ channels, samples }: Wav): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(HEADER_BYTES + samples.byteLength);
  const view = new DataView(bytes.buffer);
  const blockAlign = channels * BYTES_PER_SAMPLE;
  const tag = (offset: number, text: string) =>
    bytes.set([...text].map((letter) => letter.charCodeAt(0)), offset);
  tag(0, "RIFF");
  view.setUint32(4, bytes.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, PCM, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BYTES_PER_SAMPLE * 8, true);
  tag(36, "data");
  view.setUint32(40, samples.byteLength, true);
  bytes.set(
    new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength),
    HEADER_BYTES,
  );
  return bytes;
}

/**
 * Makes the soundtrack for one set of cuts, as one WAV to play from start to
 * end. Only the keeps matter, so other edits can reuse the same track.
 */
export function buildAudioTrack(
  sourceWav: Uint8Array,
  keepSegments: readonly KeepSegment[],
): Uint8Array<ArrayBuffer> {
  const { channels, samples } = decodeWav(sourceWav);
  const schedule = buildSchedule(keepSegments);
  return encodeWav({
    channels,
    samples: spliceSamples(samples, channels, schedule),
  });
}
