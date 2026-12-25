// Runs external programs without a shell, and gives each job its own folder.
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";

export type ProcessErrorCode = "not_found" | "timeout" | "aborted" | "failed" | "output_too_large";

export class ProcessError extends Error {
  readonly code: ProcessErrorCode;
  readonly stderr: string;
  readonly stdout: string;

  /**
   * @param stderr end of the program's error output, for debugging
   * @param stdout only when the program ended with an error code
   */
  constructor(code: ProcessErrorCode, stderr = "", stdout = "") {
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
  const passed = Object.entries(process.env).filter(([name]) =>
    PASSED_ON.includes(name.toUpperCase()),
  );
  // Next.js declares NODE_ENV as always set. Here it is left out on purpose.
  return Object.fromEntries(passed) as NodeJS.ProcessEnv;
}

interface RunOptions {
  timeoutMs: number;
  signal?: AbortSignal;
  /** limit for stdout */
  maxOutputBytes?: number;
  /** Takes stdout piece by piece instead. The program waits until each is done with. */
  onOutput?: (chunk: Buffer) => Promise<void>;
  /** Gets the end of the error output when the program ends well. */
  onErrors?: (stderr: string) => void;
  /** For stdin: a text, or pieces that are asked for as fast as the program reads. Without it, stdin is closed. */
  input?: string | AsyncIterable<Uint8Array>;
  cwd?: string;
  /** added to the few variables passed on */
  env?: Record<string, string>;
}

/**
 * Resolves with stdout once the program exits with code 0. The promise settles
 * only after the program has ended, so its files can be deleted safely.
 *
 * @param args passed as they are, never through a shell
 */
export function runProcess(file: string, args: string[], options: RunOptions): Promise<string> {
  const { timeoutMs, signal, maxOutputBytes = 10_000_000, onOutput, onErrors, input, cwd, env } = options;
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
    let failure: ProcessErrorCode | null = null;
    const stop = (code: ProcessErrorCode) => {
      failure ??= code;
      child.kill("SIGKILL");
      // On Linux, output that is left paused would keep "close" from ever coming.
      child.stdout.resume();
    };
    if (input === undefined || typeof input === "string") child.stdin.end(input ?? "");
    else {
      const pieces = Readable.from(input, { objectMode: false });
      pieces.on("error", () => stop("failed"));
      child.stdin.on("close", () => pieces.destroy());
      pieces.pipe(child.stdin);
    }
    const onAbort = () => stop("aborted");
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => stop("timeout"), timeoutMs);

    const output: Buffer[] = [];
    let size = 0;
    let stderr = "";
    let taken = Promise.resolve();
    child.stdout.on("data", (chunk: Buffer) => {
      if (onOutput) {
        if (failure) return;
        child.stdout.pause();
        // In a row, because Node.js resumes the output by itself when the program ends.
        taken = taken.then(async () => {
          if (failure) return;
          await onOutput(chunk);
          child.stdout.resume();
        }).catch(() => stop("failed"));
        return;
      }
      size += chunk.length;
      if (size > maxOutputBytes) stop("output_too_large");
      else output.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
    });
    const settle = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    child.on("error", (error: NodeJS.ErrnoException) => {
      // An error after the start leaves "close" to report the result.
      if (child.pid !== undefined) return;
      settle();
      reject(new ProcessError(error.code === "ENOENT" ? "not_found" : "failed"));
    });
    child.on("close", async (code) => {
      await taken;
      if (child.pid === undefined) return;
      settle();
      if (failure) reject(new ProcessError(failure, stderr));
      else {
        const stdout = Buffer.concat(output).toString("utf8");
        if (code !== 0) reject(new ProcessError("failed", stderr, stdout));
        else {
          onErrors?.(stderr);
          resolve(stdout);
        }
      }
    });
  });
}

/** Creates a private folder, and deletes it however the work ends. */
export async function withJobDirectory<T>(work: (directory: string) => Promise<T>): Promise<T> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "reelchemy-job-"));
  try {
    return await work(directory);
  } finally {
    // Windows can hold a file for a moment after its program ends.
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
