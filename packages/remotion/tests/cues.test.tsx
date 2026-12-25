import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  applyPatch,
  compileInitialEdl,
  type EdlOperation,
  type EdlV1,
  SfxTypeSchema,
} from "@reelchemy/edl";
import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Html5Audio } from "remotion";
import { describe, expect, it } from "vitest";
import { Cues } from "../src/Cues.tsx";
import { decodeWav } from "../src/index.ts";
import { Title, TitleCard } from "../src/overlays/TitleCard.tsx";

const root = path.resolve(import.meta.dirname, "../../..");
const analysis = { sourceDurationMs: 4_000, silences: [] };
// A word every half second: w_0 at 0 ms up to w_7 at 3500 ms.
const base = compileInitialEdl(
  Array.from({ length: 8 }, (_, i) => ({
    id: `w_${i}`,
    text: `word${i}`,
    startMs: i * 500,
    endMs: i * 500 + 400,
    confidence: 1,
    isFiller: false,
    timing: "measured" as const,
  })),
  analysis,
);
const change = (edl: EdlV1, ...operations: EdlOperation[]) => {
  const result = applyPatch(edl, { summary: "test", operations }, analysis, "r");
  if (!result.ok) throw new Error(result.error.message);
  return result.edl;
};
const title = (anchorWordId: string, durationMs = 1_000): EdlOperation => ({
  op: "add_overlay",
  overlay: { text: "Big news", anchorWordId, durationMs, position: "top", scale: 1 },
});
const sound = (anchorWordId: string, volume = 0.6): EdlOperation => ({
  op: "add_sfx",
  sfx: { type: "ding", anchorWordId, volume },
});

/** [kind, first frame, frames] of every cue that would play. */
const placed = (edl: EdlV1) => {
  const { children } = (Cues({ edl }) as ReactElement<{ children: unknown[] }>).props;
  return (children.flat() as unknown[])
    .filter((el) => isValidElement<{ from: number; durationInFrames: number; children: ReactElement<Record<string, unknown>> }>(el))
    .map(({ props }) => ({
      at: [props.from, props.durationInFrames],
      cue: props.children,
    }));
};

describe("the shared files", () => {
  it("hold the same fonts, with their licenses, in the web app and the export", async () => {
    await promisify(execFile)(process.execPath, [path.join(root, "scripts/sync-assets.ts")]);
    const source = path.join(root, "packages/remotion/public/fonts");
    const copy = path.join(root, "apps/web/public/fonts");
    const names = ["Anton-OFL.txt", "Anton.ttf", "Caveat-OFL.txt", "Caveat.ttf", "Manrope-OFL.txt", "Manrope.ttf"];
    expect((await readdir(source)).sort()).toEqual(names);
    expect((await readdir(copy)).sort()).toEqual(names);
    for (const name of names) {
      expect((await readFile(path.join(source, name))).equals(await readFile(path.join(copy, name)))).toBe(true);
    }
  });


  it("are the same sounds in the web app and the export", async () => {
    await promisify(execFile)(process.execPath, [path.join(root, "scripts/sync-assets.ts")]);
    const source = path.join(root, "packages/remotion/public/sfx");
    const copy = path.join(root, "apps/web/public/sfx");
    const names = SfxTypeSchema.options.map((type) => `${type}.wav`);
    expect((await readdir(source)).sort()).toEqual([...names, "LICENSE.md"].sort());
    expect((await readdir(copy)).sort()).toEqual((await readdir(source)).sort());
    for (const name of names) {
      const bytes = await readFile(path.join(source, name));
      expect(bytes.equals(await readFile(path.join(copy, name)))).toBe(true);
    }
  });

  it("are short, clean and never clip", async () => {
    for (const type of SfxTypeSchema.options) {
      const file = path.join(root, `packages/remotion/public/sfx/${type}.wav`);
      const { channels, samples } = decodeWav(await readFile(file)); // 48 kHz or it throws
      // With one channel, an export is 3 dB quieter than the preview.
      expect(channels).toBe(2);
      expect(samples.filter((_, i) => i % 2 === 0)).toEqual(samples.filter((_, i) => i % 2 === 1));
      expect(samples.length / 2 / 48_000).toBeLessThan(1.5);
      const loudest = samples.reduce((top, v) => Math.max(top, Math.abs(v)), 0);
      expect(loudest / 32_767).toBeCloseTo(0.7, 2);
      expect([samples[0], samples.at(-1)]).toEqual([0, 0]);
    }
  });
});

describe("a cue", () => {
  it("starts with its word, after earlier cuts", () => {
    const edl = change(base, title("w_4"), sound("w_4"));
    expect(placed(edl).map((c) => c.at)).toEqual([[60, 30], [60, 60]]);
    const cut = change(edl, { op: "toggle_words_deleted", wordIds: ["w_1"], deleted: true });
    // 500 to 900 ms is gone, which is 12 frames.
    expect(placed(cut).map((c) => c.at[0])).toEqual([48, 48]);
  });

  it("disappears with its word and returns with it", () => {
    const edl = change(base, title("w_4"), sound("w_4"), sound("w_0"));
    const toggle = (deleted: boolean): EdlOperation => ({
      op: "toggle_words_deleted",
      wordIds: ["w_4"],
      deleted,
    });
    const removed = change(edl, toggle(true));
    expect(placed(removed).map((c) => c.at[0])).toEqual([0]);
    expect(removed.overlays).toEqual(edl.overlays); // still in the edit
    expect(placed(change(removed, toggle(false)))).toEqual(placed(edl));
  });

  it("ends with the video", () => {
    const edl = change(base, title("w_7", 6_000), sound("w_7"));
    expect(placed(edl).map((c) => c.at)).toEqual([[105, 15], [105, 15]]);
  });

  it("plays its own file at its own volume", () => {
    const edl = change(base, sound("w_0", 0.25), sound("w_1", 1));
    expect(placed(edl).map(({ cue }) => [cue.type, cue.props])).toEqual([
      [Html5Audio, { src: "/sfx/ding.wav", volume: 0.25 }],
      [Html5Audio, { src: "/sfx/ding.wav", volume: 1 }],
    ]);
  });

  it("draws nothing for an empty edit", () => {
    expect(placed(base)).toEqual([]);
  });
});

describe("a title", () => {
  const edl = change(base, title("w_0"));
  const overlay = edl.overlays[0]!;
  const draw = (frame: number, changes = {}) =>
    renderToStaticMarkup(
      <Title overlay={{ ...overlay, ...changes }} frame={frame} durationInFrames={30} />,
    );
  const opacity = (frame: number) => Number(/opacity:([\d.]+)/.exec(draw(frame))?.[1]);

  it("gets the overlay it belongs to", () => {
    const [{ cue } = { cue: null }] = placed(edl);
    expect(cue?.type).toBe(TitleCard);
    expect(cue?.props).toEqual({ overlay });
  });

  it("fades in and out", () => {
    expect([opacity(0), opacity(3), opacity(6), opacity(24), opacity(27)]).toEqual([0, 0.5, 1, 1, 0.5]);
    expect(opacity(29)).toBeGreaterThan(0);
  });

  it("follows position and scale, and escapes its text", () => {
    expect(draw(10)).toContain("top:14%");
    expect(draw(10, { position: "center" })).toContain("top:45%");
    expect(draw(10, { scale: 1.5 })).toContain("font-size:96px");
    expect(draw(10, { text: "<b>" })).toContain("&lt;b&gt;");
  });
});
