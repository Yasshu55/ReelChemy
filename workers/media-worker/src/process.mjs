// Runs external programs without a shell, and gives each job its own folder.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/** @typedef {"not_found" | "timeout" | "aborted" | "failed" | "output_too_large"} ProcessErrorCode */

export class ProcessError extends Error {
  /**
   * @param {ProcessErrorCode} code
   * @param {string} [stderr] end of the program's error output, for debugging
   * @param {string} [stdout] only when the program ended with an error code
   */
  constructor(code, stderr = "", stdout = "") {
    super(`process ${code}`);
    this.name = "ProcessError";
    this.code = code;
    this.stderr = stderr;
    this.stdout = stdout;
  }
}

// The worker's own environment holds every secret in .env.local. Media tools
// parse untrusted files, so they get only what a program needs to start.
const PASSED_ON = ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "TMPDIR", "HOME", "LANG"];

export function childEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) =>
      PASSED_ON.includes(name.toUpperCase()),
    ),
  );
}

/**
 * @typedef {object} RunOptions
 * @property {number} timeoutMs
 * @property {AbortSignal} [signal]
 * @property {number} [maxOutputBytes] limit for stdout
 * @property {string} [input] text for stdin. Without it, stdin is closed
 * @property {string} [cwd]
 * @property {Record<string, string>} [env] added to the few variables passed on
 */

/**
 * Resolves with stdout once the program exits with code 0. The promise settles
 * only after the program has ended, so its files can be deleted safely.
 *
 * @param {string} file
 * @param {string[]} args passed as they are, never through a shell
 * @param {RunOptions} options
 * @returns {Promise<string>}
 */
export function runProcess(file, args, options) {
  const { timeoutMs, signal, maxOutputBytes = 10_000_000, input, cwd, env } = options;
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProcessError("aborted"));
    const child = spawn(file, args, {
      env: { ...childEnvironment(), ...env },
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      ...(cwd === undefined ? {} : { cwd }),
    });
    // A program may end before it has read everything.
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
    /** @type {ProcessErrorCode | null} */
    let failure = null;
    /** @param {ProcessErrorCode} code */
    const stop = (code) => {
      failure ??= code;
      child.kill("SIGKILL");
    };
    const onAbort = () => stop("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => stop("timeout"), timeoutMs);

    /** @type {Buffer[]} */
    const output = [];
    let size = 0;
    let stderr = "";
    child.stdout.on("data", (/** @type {Buffer} */ chunk) => {
      size += chunk.length;
      if (size > maxOutputBytes) stop("output_too_large");
      else output.push(chunk);
    });
    child.stderr.on("data", (/** @type {Buffer} */ chunk) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
    });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (/** @type {NodeJS.ErrnoException} */ error) => {
      // An error after the start leaves "close" to report the result.
      if (child.pid !== undefined) return;
      settle();
      reject(new ProcessError(error.code === "ENOENT" ? "not_found" : "failed"));
    });
    child.on("close", (code) => {
      if (child.pid === undefined) return;
      settle();
      if (failure) reject(new ProcessError(failure, stderr));
      else {
        const stdout = Buffer.concat(output).toString("utf8");
        if (code !== 0) reject(new ProcessError("failed", stderr, stdout));
        else resolve(stdout);
      }
    });
  });
}

/**
 * Creates a private folder, and deletes it however the work ends.
 *
 * @template T
 * @param {(directory: string) => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withJobDirectory(work) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "reelchemy-job-"));
  try {
    return await work(directory);
  } finally {
    // Windows can hold a file for a moment after its program ends.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
