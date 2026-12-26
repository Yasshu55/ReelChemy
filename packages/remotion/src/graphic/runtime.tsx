// Runs the drawing that a model wrote, in a page of its own: a sandboxed frame
// without a network, an origin or any way to the page around it (SPEC.md
// §7.10). Only the worker loads this. scripts/bundle.ts makes it one file.
import { Component, Fragment, type ReactNode, useMemo } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { Easing, interpolate, interpolateColors, random, spring } from "remotion";
import type { FromDrawing, GraphicProps, ToDrawing } from "./contract.ts";
import { drawElement } from "./guard.ts";

const FPS = 30;
let frame = 0;
let given: GraphicProps | null = null;
let failed = false;

const { parent } = window;
const tell = (message: FromDrawing) => parent.postMessage(message, "*");
const fail = (error: unknown) => {
  if (failed) return;
  failed = true;
  tell({ type: "failed", message: String(error instanceof Error ? error.message : error).slice(0, 300) });
};

// The policy of the page blocks the network. These could talk without it.
for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel", "WebTransport", "Worker", "SharedWorker", "BroadcastChannel"]) {
  Object.defineProperty(window, name, { value: undefined, configurable: false, writable: false });
}

function AbsoluteFill({ style, children }: { style?: object; children?: ReactNode }) {
  return drawElement("div", { style: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, width: "100%", height: "100%", display: "flex", flexDirection: "column", ...style } }, children);
}

/** All that a drawing may import. The worker's check has the same two lists. */
const libraries = {
  react: Object.freeze({ Fragment, useMemo }),
  remotion: Object.freeze({
    AbsoluteFill,
    Easing,
    interpolate,
    interpolateColors,
    random,
    spring,
    useCurrentFrame: () => frame,
    useVideoConfig: () => ({ fps: FPS, width: given!.width, height: given!.height, durationInFrames: given!.durationInFrames }),
  }),
};
/** `items[i]`, with a number and nothing else. */
const index = (value: unknown): number => {
  if (typeof value !== "number") throw new Error("only a number may stand in square brackets. Use find for a name");
  return value;
};

type Drawing = (props: GraphicProps) => ReactNode;
type Make = (draw: typeof drawElement, fragment: typeof Fragment, at: typeof index, from: typeof libraries) => unknown;
let drawing: Drawing | null = null;
Object.defineProperty(window, "__drawing", {
  value: (make: Make) => {
    if (drawing) return;
    try {
      const made = make(drawElement, Fragment, index, libraries);
      if (typeof made !== "function") throw new Error("the default export is not a component");
      drawing = made as Drawing;
    } catch (error) {
      fail(error);
    }
  },
});
window.addEventListener("error", ({ error, message }) => fail(error ?? message));

class Catch extends Component<{ children: ReactNode }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override componentDidCatch(error: unknown) {
    fail(error);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

const place = document.createElement("div");
document.body.append(place);
const root = createRoot(place, { onCaughtError: () => {}, onUncaughtError: fail });
let fontsLoaded: Promise<unknown> | undefined;

async function draw({ frame: wanted, props, fonts }: ToDrawing) {
  document.body.style.margin = "0";
  Object.assign(place.style, { position: "absolute", top: "0", left: "0", width: `${props.width}px`, height: `${props.height}px`, overflow: "hidden", fontFamily: props.fonts.main, color: props.colors.text });
  fontsLoaded ??= Promise.all(
    [["ReelChemy Sans", "Manrope", "200 800"], ["ReelChemy Script", "Caveat", "400 700"], ["ReelChemy Narrow", "Anton", "400"]].map(async ([family, file, weight]) => {
      document.fonts.add(await new FontFace(family!, `url("${fonts}${file}.ttf")`, { weight: weight! }).load());
    }),
  );
  await fontsLoaded;
  [frame, given] = [wanted, props];
  if (!drawing) return fail("there is no component");
  // A new copy each time, so that no frame can change what the next one gets.
  flushSync(() => root.render(<Catch>{drawElement(drawing, structuredClone(props)) as ReactNode}</Catch>));
  await document.fonts.ready;
  // Two frames of the browser, until it has painted this one.
  requestAnimationFrame(() => requestAnimationFrame(() => failed || tell({ type: "drawn", frame: wanted })));
}

window.addEventListener("message", ({ source, data }) => {
  if (source === parent) draw(data as ToDrawing).catch(fail);
});
window.addEventListener("load", () => tell({ type: "ready" }));
