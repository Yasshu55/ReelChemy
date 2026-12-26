import type { EdlV1 } from "@reelchemy/edl";
import { staticFile } from "remotion";
import { FACES } from "./font-names.ts";

export * from "./font-names.ts";

/** Whether a video shows any text in the bundled faces. */
export function usesDesignFonts(edl: Pick<EdlV1, "captionStyle" | "scenes">): boolean {
  return edl.captionStyle.preset === "signature" || (edl.scenes?.length ?? 0) > 0;
}

let loading: Promise<void> | undefined;

/** Reads the bundled faces, once per page. A failed try can be repeated. */
export function loadDesignFonts(): Promise<void> {
  loading ??= Promise.all(
    FACES.map(async ({ family, file, weight }) => {
      const face = new FontFace(family, `url("${staticFile(file)}")`, { weight });
      document.fonts.add(await face.load());
    }),
  ).then(
    () => {},
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}
