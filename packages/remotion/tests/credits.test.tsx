import { type EdlV1, compileInitialEdl } from "@reelchemy/edl";
import { isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Credits, creditText } from "../src/overlays/Credits.tsx";

const word = (n: number) => ({ id: `w_${n}`, text: "word", startMs: n * 1_000, endMs: n * 1_000 + 900, confidence: 1, isFiller: false, timing: "measured" as const });
const base = compileInitialEdl([0, 1, 2, 3, 4, 5, 6].map(word), { sourceDurationMs: 7_000, silences: [] });
const ids = ["a", "b", "c", "d"].map((letter) => letter.repeat(8) + "-0000-4000-8000-000000000000");
const edl: EdlV1 = {
  ...base,
  showCredits: true,
  scenes: ids.map((assetId, n) => ({
    id: `scene_${n}`, firstWordId: `w_${n}`, lastWordId: `w_${n}`, purpose: "x", layout: "cover", framing: { move: "hold", wordId: null }, heading: null,
    elements: [{ kind: "clip", version: 1, assetId, treatment: "full" }], reveals: [], returnsTo: null,
  })),
};
const file = (credit?: string) => ({ url: "x", width: 1, height: 1, ...(credit ? { credit } : {}) });
const assets = { [ids[0]!]: file("Ann, CC BY 4.0"), [ids[1]!]: file(), [ids[2]!]: file("Bo <b>, CC0"), [ids[3]!]: file("Ann, CC BY 4.0"), unused: file("Nobody") };

it("names each author of a shown file once, over the last four seconds", () => {
  expect(creditText(edl, assets)).toBe("Ann, CC BY 4.0  ·  Bo <b>, CC0");
  const layer = Credits({ edl, assets }) as ReactElement<{ from: number; durationInFrames: number; children: ReactElement }>;
  const { from, durationInFrames, children } = layer.props;
  expect(durationInFrames).toBe(120);
  expect(from).toBeGreaterThan(0);
  expect(isValidElement(children) && renderToStaticMarkup(children)).toContain("Bo &lt;b&gt;, CC0");
});

it("fits a short video", () => {
  const short = { ...edl, keepSegments: [{ ...edl.keepSegments[0]!, startMs: 0, endMs: 2_000 }] };
  expect((Credits({ edl: short, assets }) as ReactElement<object>).props).toMatchObject({ from: 0, durationInFrames: 60 });
});

it("shows nothing unless it is switched on and there is somebody to name", () => {
  expect(Credits({ edl: { ...edl, showCredits: false }, assets })).toBeNull();
  const { showCredits: _, ...without } = edl;
  expect(Credits({ edl: without, assets })).toBeNull();
  expect(Credits({ edl, assets: undefined })).toBeNull();
});
