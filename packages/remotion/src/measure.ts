import { canWrite } from "./fonts.ts";

/*
 * Text widths without a browser. Line breaks and sizes are planned from these,
 * so they are the same in the Player, in the export and in tests, and known
 * before a text appears.
 */

export type Face = "sans" | "script";
type AnyFace = Face | "narrow";

/** Drawn a little tighter than the font is made, as headlines are. */
export const SANS_SPACING = -0.03;

/** From " " to "~" in thousandths of the font size, Manrope 800, Caveat 700 and Anton. */
const ASCII: Record<AnyFace, readonly number[]> = {
  sans: [
    200, 376, 492, 935, 641, 900, 674, 276, 462, 462, 474, 570, 316, 420, 320, 448, 674, 454, 604,
    591, 615, 589, 622, 544, 623, 622, 357, 356, 645, 750, 645, 563, 917, 683, 637, 746, 710, 590,
    530, 741, 734, 296, 513, 665, 541, 860, 729, 758, 650, 758, 670, 671, 610, 726, 653, 989, 672,
    630, 680, 429, 448, 429, 684, 660, 555, 583, 624, 583, 625, 608, 386, 624, 636, 296, 301, 552,
    296, 916, 636, 627, 624, 625, 412, 547, 444, 636, 568, 814, 563, 570, 535, 459, 316, 459, 734,
  ],
  script: [
    242, 210, 237, 559, 450, 600, 564, 117, 330, 330, 363, 446, 198, 326, 198, 330, 450, 450, 450,
    450, 450, 434, 471, 446, 450, 438, 198, 198, 446, 446, 446, 374, 643, 511, 523, 477, 587, 534,
    466, 494, 574, 409, 315, 508, 426, 729, 619, 505, 468, 492, 544, 495, 458, 482, 490, 720, 524,
    504, 522, 330, 330, 330, 446, 446, 353, 446, 444, 364, 402, 334, 300, 364, 473, 196, 213, 374,
    178, 569, 459, 362, 378, 377, 360, 350, 331, 370, 331, 517, 343, 341, 315, 330, 330, 330, 446,
  ],
  narrow: [
    234, 229, 429, 546, 462, 1057, 520, 214, 291, 291, 452, 355, 236, 311, 229, 405, 494, 331, 494,
    494, 494, 494, 494, 494, 494, 494, 242, 245, 321, 311, 321, 492, 864, 485, 479, 474, 493, 412,
    399, 485, 499, 227, 466, 472, 397, 746, 498, 486, 472, 494, 477, 461, 396, 474, 469, 712, 484,
    446, 410, 318, 405, 318, 474, 365, 317, 483, 501, 491, 498, 488, 280, 504, 505, 243, 263, 491,
    248, 758, 499, 497, 501, 498, 347, 475, 305, 499, 461, 696, 459, 461, 386, 340, 216, 340, 493,
  ],
};
/** Wide enough for other letters. Marks take no room of their own. */
const OTHER: Record<AnyFace, number> = { sans: 700, script: 520, narrow: 520 };
const FULL_WIDTH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}]/u;

/** The face a word is drawn in. No other font imitates handwriting. */
export function faceOf(word: { text: string; lettering?: Face | undefined }): Face {
  return word.lettering === "script" && canWrite(word.text) ? "script" : "sans";
}

/** The width of a text, in units of its font size. Kerning makes it smaller. */
export function textWidth(text: string, face: AnyFace): number {
  let width = 0;
  for (const character of text.normalize("NFC")) {
    if (/\p{M}/u.test(character)) continue;
    const ascii = ASCII[face][character.charCodeAt(0) - 32];
    width += (ascii ?? (FULL_WIDTH.test(character) ? 1_050 : OTHER[face])) / 1_000;
    if (face === "sans") width += SANS_SPACING;
  }
  return width;
}
