import type { EdlV1 } from "@reelchemy/edl";
import { staticFile } from "remotion";

/**
 * The font of titles and of the three older caption looks. None is bundled, so
 * the machine that draws the video needs one of these for every script it
 * shows. The export container must install the Noto fonts.
 */
export const FONT_FAMILY = [
  "Inter",
  "'Segoe UI'",
  "'Noto Sans'",
  "'Nirmala UI'", // Indian scripts on Windows
  "'Noto Sans Devanagari'",
  "'Noto Sans Tamil'",
  "'Noto Sans Telugu'",
  "'Noto Sans Kannada'",
  "'Noto Sans Malayalam'",
  "'Noto Sans Bengali'",
  "'Noto Sans Gujarati'",
  "'Noto Sans Gurmukhi'",
  "'Noto Sans Oriya'",
  "sans-serif",
].join(", ");

/*
 * The bundled faces of Signature and the scenes (SPEC.md §7.4). Their names are
 * our own, so an installed font can never stand in for a missing file.
 */
const FACES = [
  { family: "ReelChemy Sans", file: "fonts/Manrope.ttf", weight: "200 800" },
  { family: "ReelChemy Script", file: "fonts/Caveat.ttf", weight: "400 700" },
  { family: "ReelChemy Narrow", file: "fonts/Anton.ttf", weight: "400" },
] as const;

/** Has Latin, Greek and Cyrillic. Other scripts use the fonts above. */
export const DESIGN_FONT = `'${FACES[0].family}', ${FONT_FAMILY}`;
/** Only for text that `canWrite` accepts. */
export const SCRIPT_FONT = `'${FACES[1].family}', ${DESIGN_FONT}`;

/** Tall capitals for giant words. Only for text that `canWriteNarrow` accepts. */
export const NARROW_FONT = `'${FACES[2].family}', ${DESIGN_FONT}`;
export const canWriteNarrow = (text: string) => /\p{Script=Latin}/u.test(text) && /^[\u0020-\u017f\u2010-\u2026]+$/u.test(text);

/** Whether the handwriting font has the letters of a text. */
export function canWrite(text: string): boolean {
  return /[\p{Script=Latin}\p{Script=Cyrillic}]/u.test(text) && !/[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Common}\p{Script=Inherited}]/u.test(text);
}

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
