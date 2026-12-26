// Builds the worker's image on Modal and checks it from the inside, without
// secrets or network there. Uses a little of the account's compute credit.
// See docs/modal.md. Run it by name:
//   pnpm exec vitest run tests/container.live.test.ts
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const root = path.resolve(import.meta.dirname, "..");
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

interface Report {
  problems: string[];
  versions: Record<string, string>;
  fonts: Record<string, string>;
  speech: { model: string; words: number; ms: number; text: string };
  files: number;
  frames: number;
  renderMs: number;
  exportBytes: number;
  picture: string;
}

it("builds a complete image without anything private", { timeout: 25 * 60_000 }, async () => {
  const folder = path.join(root, "test-results");
  await mkdir(folder, { recursive: true });
  const file = path.join(folder, "container.json");
  await promisify(execFile)(
    python,
    ["-m", "modal", "run", "workers/media-worker/modal_app.py", "--output", file],
    { cwd: root, env: { ...process.env, PYTHONUTF8: "1" }, windowsHide: true, maxBuffer: 50_000_000 },
  ).catch((error: { stdout?: string; stderr?: string }) => {
    // A failed check still wrote its report, which says more.
    console.error(`${error.stdout ?? ""}\n${error.stderr ?? ""}`.slice(-3_000));
  });
  const { picture, ...report } = JSON.parse(await readFile(file, "utf8")) as Report;
  // Look at this: every script must be readable.
  await writeFile(path.join(folder, "container-captions.jpg"), Buffer.from(picture, "base64"));
  console.log(report);
  expect(report.problems).toEqual([]);
  expect(report.versions.node).toMatch(/^v22\./);
  expect(report.speech.words).toBeGreaterThan(15);
  expect(report.frames).toBe(180);
  expect(report.exportBytes).toBeGreaterThan(100_000);
});
