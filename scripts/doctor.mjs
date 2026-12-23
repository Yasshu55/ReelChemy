// Checks the local machine: tool versions, temp folder and settings.
// Prints setting names and states only, never values.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");

/** @typedef {"ok" | "warn" | "fail"} Status */
/** @typedef {{ status: Status, name: string, detail: string }} Check */
/** @typedef {Record<string, string | undefined>} Env */

/** Settings that later tickets add. Listed so accounts can be set up early. */
export const UPCOMING_SETTINGS = [
  {
    ticket: "0.8",
    names: [
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "R2_SECRET_ACCESS_KEY",
      "R2_BUCKET",
    ],
  },
  { ticket: "1.1", names: ["DATABASE_URL"] },
  { ticket: "1.4", names: ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"] },
  { ticket: "1.10", names: ["DEEPGRAM_API_KEY"] },
  { ticket: "1.11", names: ["SARVAM_API_KEY"] },
];

/**
 * @param {string} file
 * @param {string[]} args
 * @returns {Promise<string | null>} first output line, or null if it cannot run
 */
async function versionOf(file, args) {
  try {
    const { stdout } = await run(file, args, {
      cwd: root,
      shell: false,
      timeout: 15_000,
      windowsHide: true,
    });
    return stdout.split(/\r?\n/, 1)[0]?.trim() || null;
  } catch {
    return null;
  }
}

/**
 * Finds pnpm without a shell. On Windows `pnpm` is usually a .cmd shim, which
 * Node cannot start directly, so this resolves the script behind the shim.
 *
 * @param {Env} env
 * @param {NodeJS.Platform} platform
 * @returns {{ file: string, args: string[] }[]}
 */
export function pnpmCandidates(env, platform) {
  if (platform !== "win32") return [{ file: "pnpm", args: ["--version"] }];
  const searchPath = env.PATH ?? env.Path ?? "";
  return searchPath
    .split(";")
    .filter(Boolean)
    .flatMap((dir) => {
      const exe = path.join(dir, "pnpm.exe");
      const scripts = [
        path.join(dir, "node_modules", "pnpm", "bin", "pnpm.cjs"),
        path.join(dir, "node_modules", "pnpm", "bin", "pnpm.mjs"),
        path.join(dir, "node_modules", "corepack", "dist", "pnpm.js"),
      ];
      return [
        ...(existsSync(exe) ? [{ file: exe, args: ["--version"] }] : []),
        ...scripts
          .filter((script) => existsSync(script))
          .map((script) => ({
            file: process.execPath,
            args: [script, "--version"],
          })),
      ];
    });
}

/** @returns {Promise<Check[]>} */
async function checkRuntime() {
  /** @type {{ packageManager: string, engines: { node: string } }} */
  const manifest = JSON.parse(
    await readFile(path.join(root, "package.json"), "utf8"),
  );
  const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
  const nodeOk = major === 22 && minor >= 19;

  const wanted = manifest.packageManager.split("@")[1] ?? "";
  let pnpm = null;
  for (const { file, args } of pnpmCandidates(process.env, process.platform)) {
    pnpm = await versionOf(file, args);
    if (pnpm) break;
  }
  return [
    {
      status: nodeOk ? "ok" : "fail",
      name: "Node.js",
      detail: nodeOk
        ? process.versions.node
        : `${process.versions.node}, needs ${manifest.engines.node}`,
    },
    {
      status: pnpm === wanted ? "ok" : pnpm ? "warn" : "fail",
      name: "pnpm",
      detail:
        pnpm === wanted ? wanted : `${pnpm ?? "not found"}, pinned to ${wanted}`,
    },
  ];
}

/**
 * @param {Env} env
 * @returns {Promise<Check[]>}
 */
async function checkMediaTools(env) {
  const tools = [
    { name: "FFmpeg", file: env.FFMPEG_PATH || "ffmpeg" },
    { name: "FFprobe", file: env.FFPROBE_PATH || "ffprobe" },
  ];
  /** @type {Check[]} */
  const checks = [];
  for (const { name, file } of tools) {
    const line = await versionOf(file, ["-version"]);
    checks.push({
      status: line ? "ok" : "warn",
      name,
      detail: line
        ? (/version (\S+)/.exec(line)?.[1] ?? "found")
        : "not found, needed from ticket 1.8",
    });
  }
  if (process.platform === "win32") {
    const wsl = await versionOf("wsl.exe", ["--status"]);
    checks.push({
      status: wsl ? "ok" : "warn",
      name: "WSL",
      detail: wsl ? "found" : "not found, needed from ticket 3.5",
    });
  }
  return checks;
}

/** @returns {Promise<Check>} */
async function checkTemp() {
  const base = os.tmpdir();
  let dir;
  try {
    dir = await mkdtemp(path.join(base, "reelchemy-doctor-"));
    await writeFile(path.join(dir, "probe"), "ok");
    return { status: "ok", name: "Temp folder", detail: `${base} is writable` };
  } catch {
    return {
      status: "fail",
      name: "Temp folder",
      detail: `${base} is not writable`,
    };
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true });
  }
}

/**
 * @param {Env} env
 * @returns {Promise<Check[]>}
 */
export async function checkSettings(env) {
  let parseWebEnv, parseWorkerEnv;
  try {
    ({ parseWebEnv } = await import("../apps/web/src/lib/env.ts"));
    ({ parseWorkerEnv } = await import("../workers/media-worker/src/env.mjs"));
  } catch {
    return [
      {
        status: "fail",
        name: "Settings",
        detail: "cannot load the validators, run `pnpm install` on Node 22",
      },
    ];
  }

  /** @type {Check[]} */
  const checks = [];
  const processes = [
    { name: "Web settings", parse: parseWebEnv },
    { name: "Worker settings", parse: parseWorkerEnv },
  ];
  for (const { name, parse } of processes) {
    try {
      parse({ ...env, NODE_ENV: env.NODE_ENV || "development" });
      checks.push({ status: "ok", name, detail: "valid" });
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid";
      const problems = message.split("\n").slice(1).map((line) => line.trim());
      checks.push({
        status: "fail",
        name,
        detail: problems.join("; ") || "invalid",
      });
    }
  }
  for (const { ticket, names } of UPCOMING_SETTINGS) {
    const missing = names.filter((name) => !env[name]);
    checks.push({
      status: missing.length === 0 ? "ok" : "warn",
      name: `For ticket ${ticket}`,
      detail:
        missing.length === 0
          ? `${names.join(", ")} set`
          : `missing ${missing.join(", ")}`,
    });
  }
  return checks;
}

async function main() {
  const envFile = path.join(root, ".env.local");
  const hasEnvFile = existsSync(envFile);
  if (hasEnvFile) process.loadEnvFile(envFile);

  /** @type {Check[]} */
  const checks = [
    ...(await checkRuntime()),
    ...(await checkMediaTools(process.env)),
    await checkTemp(),
    {
      status: hasEnvFile ? "ok" : "warn",
      name: ".env.local",
      detail: hasEnvFile ? "found" : "not found, copy .env.example",
    },
    ...(await checkSettings(process.env)),
  ];
  for (const { status, name, detail } of checks) {
    console.log(`${status.padEnd(4)}  ${name.padEnd(16)}  ${detail}`);
  }
  const failed = checks.filter((check) => check.status === "fail").length;
  console.log(
    failed === 0
      ? "\nReady for the current ticket. Warnings are needed later."
      : `\n${failed} check(s) failed. See docs/local.md.`,
  );
  process.exitCode = failed === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await main();
}
