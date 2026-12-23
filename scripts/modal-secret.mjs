// Gives Modal the settings that the media worker needs, and no others:
//   node scripts/modal-secret.mjs https://address-of-the-web-app
// The address is where Modal reports results. Prints names, never values.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { parseCloudEnv } from "../workers/media-worker/src/env.mjs";

const NEEDED = ["R2_ACCOUNT_ID", "R2_BUCKET", "WORKER_DISPATCH_KEY", "WORKER_CALLBACK_KEY"];
const OPTIONAL = ["DEEPGRAM_API_KEY", "SARVAM_API_KEY"];

/**
 * @param {Record<string, string | undefined>} settings
 * @param {string} origin
 * @returns {Record<string, string>}
 */
export function workerSecret(settings, origin) {
  const chosen = Object.fromEntries(
    [...NEEDED, ...OPTIONAL].flatMap((name) => (settings[name] ? [[name, settings[name]]] : [])),
  );
  const secret = { ...chosen, APP_ORIGIN: origin };
  parseCloudEnv({ ...secret, NODE_ENV: "production" });
  return secret;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(import.meta.dirname, "..");
  const settings = parseEnv(readFileSync(path.join(root, ".env.local"), "utf8"));
  const secret = workerSecret(settings, process.argv[2] ?? "");
  // A file, because other programs can read the arguments of a command.
  const folder = mkdtempSync(path.join(os.tmpdir(), "reelchemy-secret-"));
  try {
    const file = path.join(folder, "secret.json");
    writeFileSync(file, JSON.stringify(secret), { mode: 0o600 });
    const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
    execFileSync(
      python,
      ["-m", "modal", "secret", "create", "reelchemy-worker", "--force", "--from-json", file],
      { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, PYTHONUTF8: "1" } },
    );
    console.log(`Sent to Modal: ${Object.keys(secret).join(", ")}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
