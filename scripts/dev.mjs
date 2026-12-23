// Starts the web app and the media worker together. Stops both when either
// ends. Runs their JavaScript entry points directly, so no shell is involved.
import { execFileSync, spawn } from "node:child_process";
import path from "node:path";
import "./sync-assets.mjs";

const root = path.resolve(import.meta.dirname, "..");
const web = path.join(root, "apps", "web");
const env = { ...process.env, NODE_ENV: "development" };

const commands = [
  {
    name: "web",
    cwd: web,
    args: [
      path.join(web, "node_modules", "next", "dist", "bin", "next"),
      "dev",
      "--hostname",
      "localhost",
      "--port",
      "3000",
    ],
  },
  {
    name: "worker",
    cwd: root,
    args: [
      path.join(root, "workers", "media-worker", "src", "local-server.mjs"),
    ],
  },
];

let stopping = false;
const children = commands.map(({ name, cwd, args }) => {
  const child = spawn(process.execPath, args, {
    cwd,
    env,
    shell: false,
    stdio: "inherit",
  });
  child.on("error", () => stop(1));
  child.on("exit", (code) => {
    if (!stopping) console.error(`The ${name} process ended. Stopping.`);
    stop(code ?? 1);
  });
  return child;
});

/** @param {number} code */
function stop(code) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of children) {
    if (child.pid === undefined || child.exitCode !== null) continue;
    if (process.platform !== "win32") {
      child.kill("SIGTERM");
      continue;
    }
    // Next.js runs its server in a child of its own, which would keep the port.
    try {
      execFileSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // It has already ended.
    }
  }
}

process.on("SIGINT", () => stop(0));
process.on("SIGTERM", () => stop(0));
