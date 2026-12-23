/**
 * No font is bundled, so the machine that draws the video needs one of these
 * for every script it shows. The export container must install the Noto fonts.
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
