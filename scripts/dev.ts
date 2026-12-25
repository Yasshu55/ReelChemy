// Starts the web app and the media worker together. Stops both when either
// ends. Runs their entry points directly, so no shell is involved.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { updateStyles } from "./styles.ts";
import "./sync-assets.ts";

const root = path.resolve(import.meta.dirname, "..");
const web = path.join(root, "apps", "web");
const env = { ...process.env, NODE_ENV: "development" };
const envFile = path.join(root, ".env.local");
// The shell wins over the file, as in every process started below.
const settings: Record<string, string | undefined> = {
  ...(existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {}),
  ...process.env,
};

// LLM_MODELS wins over LLM_PROVIDER. The web app checks both.
const usesLocalCli = settings.LLM_MODELS
  ? /"provider"\s*:\s*"local-cli"/.test(settings.LLM_MODELS)
  : settings.LLM_PROVIDER === "local-cli";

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
      path.join(root, "workers", "media-worker", "src", "local-server.ts"),
    ],
  },
  // Only on request. It also refuses to start without ALLOW_LOCAL_CLI_LLM=true.
  ...(usesLocalCli
    ? [
        {
          name: "local AI",
          cwd: root,
          args: [path.join(root, "workers", "media-worker", "dev", "cli-server.ts")],
        },
      ]
    : []),
];

const { problems } = await updateStyles();
if (problems.length > 0) {
  console.error(`These styles have to be fixed. Until then the app uses its last list:\n${problems.map((line) => `  - ${line}`).join("\n")}`);
}

// Prepares exports. The first time takes about half a minute, and the app can
// be used meanwhile. Afterwards it only runs again if the composition changed.
const bundle = spawn(
  process.execPath,
  [path.join(root, "workers", "media-worker", "scripts", "bundle.ts")],
  { cwd: root, env, shell: false, stdio: "inherit" },
);
bundle.on("exit", (code) => {
  if (code && !stopping) console.error("Exports will not work until this is fixed.");
});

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

function stop(code: number) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const child of [bundle, ...children]) {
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
