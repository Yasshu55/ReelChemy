// The page around a drawing by a model (SPEC.md §7.10). It is ours, and it is
// the only one that Remotion talks to. The drawing runs in a frame that can
// send nothing but the three messages of contract.ts.
import { useEffect, useRef, useState } from "react";
import { AbsoluteFill, cancelRender, continueRender, delayRender, staticFile, useCurrentFrame } from "remotion";
import { DRAWING_ERROR, type FromDrawing, type GraphicPageProps, type ToDrawing } from "./contract.ts";

function read(data: unknown): FromDrawing | null {
  const { type, frame, message } = (typeof data === "object" && data !== null ? data : {}) as Record<string, unknown>;
  if (type === "ready") return { type };
  if (type === "drawn" && typeof frame === "number") return { type, frame };
  return type === "failed" ? { type, message: String(message).slice(0, 300) } : null;
}

export function GraphicPage({ page, graphic, background }: GraphicPageProps) {
  const now = useCurrentFrame();
  // While the next scene arrives, the last frame stays.
  const frame = Math.min(now, graphic.durationInFrames - 1);
  const holder = useRef<HTMLIFrameElement>(null);
  const [isReady, setReady] = useState(false);
  const [starting] = useState(() => delayRender("the drawing starts"));
  const waiting = useRef<{ frame: number; done: () => void } | null>(null);

  useEffect(() => {
    const listen = ({ source, data }: MessageEvent) => {
      if (source !== holder.current?.contentWindow) return;
      const said = read(data);
      if (said?.type === "failed") cancelRender(new Error(`${DRAWING_ERROR}${said.message}`));
      if (said?.type === "ready") {
        setReady(true);
        continueRender(starting);
      }
      if (said?.type === "drawn" && said.frame === waiting.current?.frame) waiting.current.done();
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [starting]);

  useEffect(() => {
    if (!isReady) return;
    const handle = delayRender(`the drawing of frame ${frame}`);
    waiting.current = { frame, done: () => continueRender(handle) };
    const fonts = new URL(staticFile("fonts/"), window.location.href).href;
    holder.current?.contentWindow?.postMessage({ type: "draw", frame, props: graphic, fonts } satisfies ToDrawing, "*");
    return () => continueRender(handle);
  }, [isReady, frame, graphic]);

  return (
    <AbsoluteFill style={background ? { backgroundColor: background } : {}}>
      <iframe ref={holder} src={page} sandbox="allow-scripts" title="drawing" style={{ width: graphic.width, height: graphic.height, border: 0 }} />
    </AbsoluteFill>
  );
}
