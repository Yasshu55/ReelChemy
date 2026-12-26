// Bundles the shared video composition for the export worker, so a render never
// waits for it. Skips the work if nothing changed since the last time.
//   node workers/media-worker/scripts/bundle.ts
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { bundle } from "@remotion/bundler";
import { build, version } from "esbuild";
import { RUNTIME_FILE } from "../src/graphic/gate.ts";
import { BUNDLE_DIRECTORY } from "../src/render.ts";

const packages = path.resolve(import.meta.dirname, "../../../packages");
const composition = path.join(packages, "remotion");
const stamp = path.join(BUNDLE_DIRECTORY, "source-hash.txt");

/** Changes with any file, or with Remotion itself. */
function sourceHash() {
  const hash = createHash("sha256");
  hash.update(createRequire(import.meta.url)("@remotion/bundler/package.json").version).update(version);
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

/** Left behind by builds that were stopped. No build takes this long. */
async function removeOldBuilds() {
  const folder = path.dirname(BUNDLE_DIRECTORY);
  if (!existsSync(folder)) return;
  for (const name of readdirSync(folder)) {
    const file = path.join(folder, name);
    if (!name.startsWith(`${path.basename(BUNDLE_DIRECTORY)}-`)) continue;
    if (Date.now() - statSync(file).mtimeMs > 15 * 60_000) await rm(file, { recursive: true, force: true });
  }
}

const wanted = sourceHash();
const isCurrent = () => existsSync(stamp) && readFileSync(stamp, "utf8") === wanted;
if (isCurrent()) {
  console.log("Export bundle is up to date");
} else {
  await removeOldBuilds();
  // Built beside the old one, so a failed or stopped build leaves that intact.
  // Two builds at once, such as of a test and pnpm dev, do not meet either.
  const next = `${BUNDLE_DIRECTORY}-${process.pid}`;
  await bundle({
    entryPoint: path.join(composition, "src/entry.ts"),
    outDir: next,
    publicDir: path.join(composition, "public"),
    enableCaching: false,
  });
  // What runs the drawings of a model, in a page of its own.
  await build({
    entryPoints: [path.join(composition, "src/graphic/runtime.tsx")],
    outfile: path.join(next, RUNTIME_FILE),
    bundle: true, minify: true, format: "iife", platform: "browser", target: "es2022", jsx: "automatic", legalComments: "none", logLevel: "warning",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  await writeFile(path.join(next, path.basename(stamp)), wanted);
  await rm(BUNDLE_DIRECTORY, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rename(next, BUNDLE_DIRECTORY).catch(async (error) => {
    await rm(next, { recursive: true, force: true });
    if (!isCurrent()) throw error;
  });
  console.log("Export bundle built");
}
