// Checks what would be deployed to Cloudflare. Nothing is uploaded.
//   pnpm --filter @reelchemy/web exec opennextjs-cloudflare build
//   node scripts/check-bundle.mjs
// Fails if the server code contains the media worker, a tool that starts
// programs, test code or a secret, or if it is too large for Workers Free.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { gzipSync } from "node:zlib";

const web = path.resolve(import.meta.dirname, "../apps/web");
/** Workers Free, compressed. */
export const MAX_GZIP_BYTES = 3 * 1024 * 1024;

/** Our own code that may reach the server. */
const OWN_CODE = /^(apps\/web\/src|packages\/(edl|remotion)\/src)\//;
const FORBIDDEN_PACKAGES = [
  /^@remotion\/(renderer|bundler|cli|lambda|compositor)/,
  /ffmpeg|ffprobe/,
  /^(execa|cross-spawn|tinyspawn|node-pty|shelljs)$/,
  /^(playwright|puppeteer|vitest|@electric-sql\/pglite|esbuild|wrangler|miniflare)/,
  /^(pg|postgres|ws)$/,
];
/** Text that only the media worker and the local AI tool contain. */
const FORBIDDEN_TEXT = ["ffprobe", "-filter_complex", "--strict-mcp-config", "@remotion/renderer"];
/** Next.js itself uses these in development. Our code never may. */
const FORBIDDEN_IMPORT = /["'](node:)?(child_process|worker_threads|cluster)["']/;

/**
 * @typedef {{ file: string, content: string }} Source an original file, from a source map
 * @param {{ sources: Source[], files: { name: string, text: string }[], secrets: Record<string, string>, gzipBytes: number }} bundle
 * @returns {string[]} what is wrong
 */
export function findProblems({ sources, files, secrets, gzipBytes }) {
  const problems = new Set();
  let own = 0;
  for (const { file, content } of sources) {
    const [, inPackage] = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file) ?? [];
    if (inPackage) {
      if (FORBIDDEN_PACKAGES.some((name) => name.test(inPackage))) {
        problems.add(`package that must not be on the server: ${inPackage}`);
      }
      continue;
    }
    if (OWN_CODE.test(file)) own += 1;
    else problems.add(`file that must not be on the server: ${file}`);
    if (FORBIDDEN_IMPORT.test(content)) problems.add(`starts programs: ${file}`);
  }
  // Without this, a build that names no sources would pass.
  if (own < 20) problems.add(`only ${own} of our own files were found, so the check is not reliable`);
  for (const { name, text } of files) {
    for (const forbidden of FORBIDDEN_TEXT) {
      if (text.includes(forbidden)) problems.add(`${name} contains "${forbidden}"`);
    }
    for (const [setting, value] of Object.entries(secrets)) {
      if (value.length >= 8 && text.includes(value)) problems.add(`${name} contains the value of ${setting}`);
    }
  }
  if (gzipBytes > MAX_GZIP_BYTES) {
    problems.add(`${Math.ceil(gzipBytes / 1024)} KiB compressed, above ${MAX_GZIP_BYTES / 1024} KiB`);
  }
  return [...problems];
}

/** Settings whose value may appear in the bundle: they are public or common words. */
const NOT_SECRET = /^(APP_ORIGIN|WORKER_ORIGIN|JWT_ISSUER|JWT_AUDIENCE|LLM_\w+|LANGFUSE_BASE_URL|\w+_PATH)$/;
/** @param {Record<string, string | undefined>} settings @returns {Record<string, string>} */
export const secretsOf = (settings) =>
  Object.fromEntries(
    Object.entries(settings).flatMap(([name, value]) =>
      value && !NOT_SECRET.test(name) ? [[name, value]] : [],
    ),
  );

/** @param {string} dir @param {(file: string) => boolean} wanted */
const filesIn = (dir, wanted) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter(wanted)
    .map((file) => path.join(dir, file));

/** @returns {Source[]} */
function readSources() {
  const server = path.join(web, ".next/server");
  /** @type {Source[]} */
  const sources = [];
  for (const file of filesIn(server, (name) => name.endsWith(".js.map"))) {
    const map = JSON.parse(readFileSync(file, "utf8"));
    /** @type {{ sources?: string[], sourcesContent?: string[] }[]} */
    const parts = map.sections?.map((/** @type {{ map: object }} */ section) => section.map) ?? [map];
    for (const part of parts) {
      part.sources?.forEach((source, i) => {
        // Turbopack's own runtime.
        if (source.startsWith("turbopack:")) return;
        sources.push({
          file: decodeURIComponent(source).replace(/^(\.\.\/)+/, "").replaceAll("\\", "/"),
          content: part.sourcesContent?.[i] ?? "",
        });
      });
    }
  }
  return sources;
}

/**
 * Makes the exact files that a deployment would upload, and checks them.
 * @param {string} out an empty folder
 * @param {Record<string, string>} secrets
 */
export function checkBundle(out, secrets) {
  if (!existsSync(path.join(web, ".open-next/worker.js"))) {
    throw new Error("Build first: pnpm --filter @reelchemy/web exec opennextjs-cloudflare build");
  }
  const wrangler = createRequire(path.join(web, "package.json")).resolve("wrangler/package.json");
  execFileSync(
    process.execPath,
    [path.join(path.dirname(wrangler), "bin/wrangler.js"), "deploy", "--dry-run", "--outdir", out],
    {
      cwd: web,
      stdio: ["ignore", "ignore", "inherit"],
      env: { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" },
    },
  );
  const worker = path.join(out, "worker.js");
  const browser = filesIn(path.join(web, ".open-next/assets"), (name) =>
    /\.(js|css|html|json|txt|map)$/.test(name),
  );
  const files = [worker, ...browser].map((file) => ({
    name: path.basename(file),
    text: readFileSync(file, "utf8"),
  }));
  const gzipBytes = gzipSync(readFileSync(worker)).length;
  return { worker, gzipBytes, problems: findProblems({ sources: readSources(), files, secrets, gzipBytes }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = mkdtempSync(path.join(os.tmpdir(), "reelchemy-bundle-"));
  try {
    const envFile = path.resolve(web, "../../.env.local");
    const settings = existsSync(envFile) ? parseEnv(readFileSync(envFile, "utf8")) : {};
    const { gzipBytes, problems } = checkBundle(out, secretsOf(settings));
    console.log(`Server code: ${Math.ceil(gzipBytes / 1024)} KiB compressed`);
    for (const problem of problems) console.error(`fail  ${problem}`);
    if (problems.length > 0) process.exitCode = 1;
    else console.log("ok    no media, command line, test code or secrets");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}
