// What an export needs on this machine: the bundle, and a browser. Uses the
// headless shell that Playwright installed, so nothing is downloaded.
import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const root = path.resolve(import.meta.dirname, "../..");

/** @returns {Record<string, string>} for the worker's settings */
export function findRenderBrowser() {
  const { RENDER_BROWSER_PATH: chosen, PLAYWRIGHT_BROWSERS_PATH } = process.env;
  if (chosen) return { RENDER_BROWSER_PATH: chosen };
  const folder =
    PLAYWRIGHT_BROWSERS_PATH ||
    (process.platform === "win32"
      ? path.join(process.env.LOCALAPPDATA ?? "", "ms-playwright")
      : path.join(os.homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache", "ms-playwright"));
  if (!existsSync(folder)) return {};
  const newest = readdirSync(folder).filter((name) => name.startsWith("chromium_headless_shell-")).sort().at(-1);
  if (!newest) return {};
  const file = readdirSync(path.join(folder, newest), { recursive: true, encoding: "utf8" }).find((name) =>
    /^(chrome-headless-shell|headless_shell)(\.exe)?$/.test(path.basename(name)),
  );
  return file ? { RENDER_BROWSER_PATH: path.join(folder, newest, file) } : {};
}

/** Builds the composition once, and again only after it changed. */
export async function makeBundle() {
  const script = path.join(root, "workers/media-worker/scripts/bundle.mjs");
  await promisify(execFile)(process.execPath, [script]);
}
