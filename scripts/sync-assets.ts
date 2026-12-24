// Copies the shared sound effects and fonts to where the web app serves them.
// The export reads the originals. `pnpm dev` and `pnpm build` run this first.
import { cp, rm } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
/** Not tracked by git, and always replaced as a whole. */
for (const folder of ["sfx", "fonts"]) {
  const to = path.join(root, "apps/web/public", folder);
  await rm(to, { recursive: true, force: true });
  await cp(path.join(root, "packages/remotion/public", folder), to, { recursive: true });
}
