// Reads speech.md, so the script, the clip and the checks cannot drift apart.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const text = readFileSync(path.join(import.meta.dirname, "speech.md"), "utf8");

/** @param {string} name */
function section(name) {
  const found = new RegExp(`<!-- ${name} -->([^]*?)<!-- end -->`).exec(text)?.[1];
  if (!found) throw new Error(`speech.md has no ${name}`);
  return found.trim();
}

export const paragraphs = section("script").split(/\r?\n\r?\n/);

/** Spellings that count as each expected word, in order. */
export const expectedWords = section("expected")
  .split(",")
  .map((word) => word.trim().split("|"));

export const clipPath = path.resolve(
  process.env.SPEECH_CLIP || path.join(import.meta.dirname, "local", "speech.mp4"),
);

export function requireClip() {
  if (!existsSync(clipPath)) {
    throw new Error(`No clip at ${clipPath}. See tests/fixtures/speech.md.`);
  }
  return clipPath;
}
