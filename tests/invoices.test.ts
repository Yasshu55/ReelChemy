// Checks the invoice clip against the real ingest code, and that the decisions
// it is judged by are possible and honest.
import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type Analysis,
  applyPatch,
  buildSchedule,
  compileInitialEdl,
  type EdlV1,
  placeWord,
} from "../packages/edl/src/index.ts";
import { decodeWav } from "../packages/remotion/src/audio-track.ts";
import { decisions, DURATION_MS, imageFile, idsOf, ingestInvoices, phrases, words } from "./fixtures/invoices.ts";

let analysis: Analysis;
let audio: Buffer;
let baseline: EdlV1;
beforeAll(async () => {
  ({ analysis, audio } = await ingestInvoices());
  baseline = compileInitialEdl(words, analysis);
}, 60_000);

const textOf = (ids: readonly string[]) =>
  ids.map((id) => words.find((word) => word.id === id)?.text ?? `missing ${id}`).join(" ");
const heard = (edl: EdlV1) => {
  const schedule = buildSchedule(edl.keepSegments);
  return edl.words.filter((word) => placeWord(schedule, word)).map(({ text }) => text).join(" ");
};
const remove = (edl: EdlV1, wordIds: readonly string[]) => {
  const operations = [{ op: "toggle_words_deleted", wordIds, deleted: true }];
  const result = applyPatch(edl, { summary: "cut", operations }, analysis, "request");
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};

describe("the clip", () => {
  it("passes ingest and stays between 10 and 15 seconds", () => {
    expect(analysis.sourceDurationMs).toBe(DURATION_MS);
    expect(DURATION_MS).toBeGreaterThanOrEqual(10_000);
    expect(DURATION_MS).toBeLessThanOrEqual(15_000);
  });

  it("pauses exactly where the transcript says nobody speaks", () => {
    const pauses = phrases.map(({ startMs }, i) => ({
      startMs: i === 0 ? 0 : phrases[i - 1]!.startMs + phrases[i - 1]!.wordEndsMs.at(-1)!,
      endMs: startMs,
    }));
    const last = phrases.at(-1)!;
    pauses.push({ startMs: last.startMs + last.wordEndsMs.at(-1)!, endMs: DURATION_MS });
    expect(analysis.silences).toHaveLength(pauses.length);
    analysis.silences.forEach((found, i) => {
      expect(Math.abs(found.startMs - pauses[i]!.startMs)).toBeLessThanOrEqual(40);
      expect(Math.abs(found.endMs - pauses[i]!.endMs)).toBeLessThanOrEqual(40);
    });
  });

  it("has a voice under every word", () => {
    const { channels, samples } = decodeWav(audio);
    for (const { text, startMs, endMs } of words) {
      const from = Math.round(startMs * 48);
      const to = Math.round(endMs * 48);
      let sum = 0;
      for (let i = from; i < to; i += 1) sum += (samples[i * channels]! / 32_768) ** 2;
      expect(Math.sqrt(sum / (to - from)), text).toBeGreaterThan(0.02);
    }
  });
});

describe("the decisions", () => {
  it("remove only the abandoned take", () => {
    expect(textOf(decisions.remove)).toBe("It took me forty,");
    expect(heard(baseline)).toContain("It took me forty, it took me forty minutes");
    expect(heard(remove(baseline, decisions.remove))).toBe(
      "Invoices ate my evenings. Every single week. it took me forty minutes per batch. " +
        "Now it takes ten minutes. That's thirty minutes saved. I got my evenings back.",
    );
  });

  it("cut without touching the words on either side", () => {
    const { keepSegments } = remove(baseline, decisions.remove);
    const kept = words.filter(({ id }) => !decisions.remove.includes(id));
    for (const { text, startMs, endMs } of kept) {
      expect(keepSegments.some((keep) => keep.startMs <= startMs && keep.endMs >= endMs), text).toBe(true);
    }
  });

  it("keep what only looks like a repeat", () => {
    expect(decisions.keep.map(({ wordIds }) => textOf(wordIds))).toEqual([
      "Every single week.", "Now it takes ten minutes.", "evenings",
    ]);
    for (const { wordIds } of decisions.keep) {
      expect(wordIds.filter((id) => decisions.remove.includes(id))).toEqual([]);
    }
  });

  it("take every figure from words that survive the cut", () => {
    const { before, after, saved } = decisions.facts;
    expect([before, after, saved].map(({ wordIds }) => textOf(wordIds))).toEqual([
      "forty minutes", "ten minutes.", "thirty minutes",
    ]);
    expect(before.value - after.value).toBe(saved.value);
    expect(new Set([before.unit, after.unit, saved.unit]).size).toBe(1);
    // "forty" is also in the removed take. The figure must not point there.
    expect(before.wordIds.some((id) => decisions.remove.includes(id))).toBe(false);
  });

  it("put the focus on a phrase per thought, mostly not its first word", () => {
    expect(decisions.focus.map(textOf)).toEqual([
      "my evenings.", "single week.", "forty minutes", "ten minutes.", "thirty minutes saved.", "evenings back.",
    ]);
    const openings = phrases.map((_, i) => idsOf(i)[0]);
    expect(decisions.focus.filter(([first]) => openings.includes(first))).toEqual([]);
    for (const ids of decisions.script) expect(decisions.focus).toContainEqual(ids);
  });

  it("give every surviving word exactly one beat", () => {
    const order = words.map(({ id }) => id);
    const covered = decisions.beats.flatMap(({ from, to }) => order.slice(order.indexOf(from), order.indexOf(to) + 1));
    expect(covered).toEqual(order.filter((id) => !decisions.remove.includes(id)));
  });
});

it("ships an invoice image that holds pixels and nothing else", async () => {
  const png = await readFile(imageFile);
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([900, 1_200]);
  const chunks = new Set<string>();
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) chunks.add(png.toString("latin1", at + 4, at + 8));
  expect([...chunks].filter((name) => !["IHDR", "sRGB", "sBIT", "PLTE", "IDAT", "IEND"].includes(name))).toEqual([]);
});
