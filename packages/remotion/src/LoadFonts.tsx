import { useEffect, useState } from "react";
import { useBufferState, useDelayRender, useRemotionEnvironment } from "remotion";
import { loadDesignFonts } from "./fonts.ts";

/**
 * Holds back the first frame until the bundled fonts are there. An export
 * without them fails instead of using another font. In the Player the editor
 * reports a failure.
 */
export function LoadFonts() {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const { delayPlayback } = useBufferState();
  const { isRendering } = useRemotionEnvironment();
  const [handle] = useState(() => delayRender("fonts"));
  useEffect(() => {
    const { unblock } = delayPlayback();
    loadDesignFonts().then(
      () => {
        unblock();
        continueRender(handle);
      },
      () => {
        unblock();
        if (isRendering) cancelRender(new Error("the fonts could not be loaded"));
      },
    );
    return unblock;
  }, [handle, continueRender, cancelRender, delayPlayback, isRendering]);
  return null;
}
