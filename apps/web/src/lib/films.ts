// The see-through films of graphics that a model drew (SPEC.md §7.10).
import { drawnEdit, type EdlV1, sceneStatus } from "@reelchemy/edl";

/**
 * Safari and every browser on an iPhone or iPad play WebM films without their
 * transparency, on a black ground. They say that they can play them, so the
 * maker of the browser is asked instead.
 */
export const playsFilms = (browser: Pick<Navigator, "vendor"> | undefined = globalThis.navigator) => !browser?.vendor?.startsWith("Apple");

/** How many the video shows. */
export function countFilms(edl: EdlV1): number {
  const status = sceneStatus(edl);
  return (drawnEdit(edl).scenes ?? []).filter(({ id, elements }) => status.get(id)?.active && elements.some(({ kind }) => kind === "generated")).length;
}
