// Bundles the shared video composition for the export worker, so a render never
// waits for it. Skips the work if nothing changed since the last time.
//   node workers/media-worker/scripts/bundle.mjs
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { BUNDLE_DIRECTORY } from "../src/render.mjs";

const packages = path.resolve(import.meta.dirname, "../../../packages");
const composition = path.join(packages, "remotion");
const stamp = path.join(BUNDLE_DIRECTORY, "source-hash.txt");

/** Changes with any file, or with Remotion itself. */
function sourceHash() {
  const hash = createHash("sha256");
  hash.update(createRequire(import.meta.url)("@remotion/bundler/package.json").version);
  for (const folder of ["remotion/src", "remotion/public", "edl/src"]) {
    const files = readdirSync(path.join(packages, folder), { recursive: true, withFileTypes: true });
    const names = files
      .filter((file) => file.isFile())
      .map((file) => path.relative(packages, path.join(file.parentPath, file.name)).replaceAll("\\", "/"))
      .sort();
    for (const name of names) hash.update(`${name}\0`).update(readFileSync(path.join(packages, name)));
  }
  return hash.digest("hex");
}

const wanted = sourceHash();
if (existsSync(stamp) && readFileSync(stamp, "utf8") === wanted) {
  console.log("Export bundle is up to date");
} else {
  // Built beside the old one, so a failed or stopped build leaves that intact.
  const next = `${BUNDLE_DIRECTORY}-next`;
  await rm(next, { recursive: true, force: true });
  await bundle({
    entryPoint: path.join(composition, "src/entry.ts"),
    outDir: next,
    publicDir: path.join(composition, "public"),
    enableCaching: false,
  });
  await rm(BUNDLE_DIRECTORY, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rename(next, BUNDLE_DIRECTORY);
  await writeFile(stamp, wanted);
  console.log("Export bundle built");
}
