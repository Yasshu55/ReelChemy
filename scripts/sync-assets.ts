// Copies the shared fonts to where the web app serves them.
// The export reads the originals. `pnpm dev` and `pnpm build` run this first.
import { cp, rm } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
/** Not tracked by git, and always replaced as a whole. */
const publicFolder = path.join(root, "apps/web/public");
// Copies of the sound effects, which were removed, may still be there.
for (const folder of ["sfx", "fonts"]) await rm(path.join(publicFolder, folder), { recursive: true, force: true });
await cp(path.join(root, "packages/remotion/public/fonts"), path.join(publicFolder, "fonts"), { recursive: true });
