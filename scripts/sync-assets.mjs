// Copies the shared sound effects to where the web app serves them. The export
// reads the originals. `pnpm dev` and `pnpm build` run this first.
import { cp, rm } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const from = path.join(root, "packages/remotion/public/sfx");
/** Not tracked by git, and always replaced as a whole. */
const to = path.join(root, "apps/web/public/sfx");

await rm(to, { recursive: true, force: true });
await cp(from, to, { recursive: true });
