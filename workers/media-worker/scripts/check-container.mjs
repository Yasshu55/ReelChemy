// Checks the finished image from the inside: that everything is there, nothing
// private is, and an export works without any network. Prints one JSON report.
// modal_app.py runs it with `modal run`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { applyPatch, buildSchedule, compileInitialEdl } from "@reelchemy/edl";
import { parseWorkerEnv } from "../src/env.mjs";
import { createMaster } from "../src/master.mjs";
import { probeMedia } from "../src/probe.mjs";
import { withJobDirectory } from "../src/process.mjs";
import { BUNDLE_DIRECTORY, createRenderHandler, exportKey } from "../src/render.mjs";

const root = path.resolve(import.meta.dirname, "../../..");
/** @type {string[]} */
const problems = [];
/** @param {boolean} ok @param {string} problem */
const need = (ok, problem) => void (ok || problems.push(problem));
/** @param {string} file @param {string[]} args */
const run = (file, args) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const versions = {
  node: process.version,
  ffmpeg: run("ffmpeg", ["-version"]).split("\n")[0],
  ffprobe: run("ffprobe", ["-version"]).split("\n")[0],
};

// Fonts for captions. Without one, Chrome draws nothing and reports no error.
const scripts = {
  hi: "नमस्ते", ta: "வணக்கம்", te: "నమస్తే", kn: "ನಮಸ್ಕಾರ", ml: "നമസ്കാരം",
  bn: "নমস্কার", gu: "નમસ્તે", pa: "ਸਤ", or: "ନମସ୍କାର", en: "Hello",
};
need(run("fc-match", ["Inter", "family"]).includes("Inter"), "font Inter is missing");
/** @type {Record<string, string>} */
const fonts = {};
for (const language of Object.keys(scripts)) {
  fonts[language] = run("fc-match", [`sans-serif:lang=${language}`, "family"]);
  need(run("fc-list", [`:lang=${language}`]) !== "", `no font for ${language}`);
}

for (const file of [path.join(BUNDLE_DIRECTORY, "index.html"), ...["whoosh", "pop", "ding", "thud"].map((name) => path.join(BUNDLE_DIRECTORY, `public/sfx/${name}.wav`))]) {
  need(existsSync(file), `missing: ${path.relative(root, file)}`);
}
for (const file of ["apps", "tests", "docs", "HANDOFF.md", ".git", ".env.local", "workers/media-worker/dev", "workers/media-worker/node_modules/@remotion/bundler"]) {
  need(!existsSync(path.join(root, file)), `must not be in the image: ${file}`);
}
/** Our own files, without the packages that were installed. @param {string} folder @returns {string[]} */
const ownFiles = (folder) =>
  readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules") return [];
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? ownFiles(file) : [path.relative(root, file)];
  });
const files = ownFiles(root);
for (const file of files) {
  need(!/(^|[\\/])\.env|local-cli|cli-server|\.(pem|key)$/.test(file), `must not be in the image: ${file}`);
}
for (const name of Object.keys(process.env)) {
  need(!/^(R2_|WORKER_|JWT_|DATABASE_URL|GOOGLE_|DEEPGRAM|SARVAM|GEMINI|LANGFUSE_)/.test(name), `setting in the image: ${name}`);
}
const online = await fetch("https://example.com", { signal: AbortSignal.timeout(5_000) }).then(() => true, () => false);
need(!online, "the network is not blocked, so the export below proves less");

// One whole export with captions in every script.
const [projectId, jobId] = [crypto.randomUUID(), crypto.randomUUID()];
const env = parseWorkerEnv({
  RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY,
  APP_ORIGIN: "https://app.example",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_BUCKET: "offline",
  WORKER_DISPATCH_KEY: "a".repeat(43),
  WORKER_CALLBACK_KEY: "b".repeat(43),
});
const store = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/`;
const never = new AbortController().signal;
/** @type {Record<string, unknown>[]} */
const events = [];
/** @type {Buffer | undefined} */
let exported;
let picture = "";
const started = performance.now();
let renderMs = 0;
let frames = 0;
try {
  await withJobDirectory(async (directory) => {
    const clip = path.join(directory, "clip.mp4");
    run("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=30:duration=6",
      "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=48000:duration=6",
      "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", clip,
    ]);
    const info = await probeMedia(env, clip, { signal: never });
    const made = await createMaster(env, clip, info, directory, { signal: never });
    const media = { "master.mp4": await readFile(made.masterFile), "audio.wav": await readFile(made.audioFile) };
    const words = Object.values(scripts).map((text, i) => ({
      id: `w_${i}`, text, startMs: i * 500, endMs: i * 500 + 400, confidence: 1, isFiller: false, timing: /** @type {const} */ ("measured"),
    }));
    const analysis = { sourceDurationMs: info.durationMs, silences: [] };
    const patched = applyPatch(
      compileInitialEdl(words, analysis),
      { summary: "check", operations: [{ op: "update_caption_style", patch: { wordsPerLine: 5, fontSize: 80 } }] },
      analysis,
      "check",
    );
    if (!patched.ok) throw new Error("bad test edit");
    frames = buildSchedule(patched.edl.keepSegments).durationInFrames;

    const real = globalThis.fetch;
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (!url.startsWith(store)) return real(input, init);
      if (init?.method === "PUT") {
        exported = Buffer.from(await /** @type {Blob} */ (init.body).arrayBuffer());
        return new Response(null, { status: 200 });
      }
      const name = path.posix.basename(new URL(url).pathname);
      return new Response(new Uint8Array(media[/** @type {keyof typeof media} */ (name)]));
    };
    const folder = `${store}derived/${projectId}/ingest`;
    const job = {
      jobId, projectId, kind: /** @type {const} */ ("render"), callbackUrl: "https://app.example/x",
      deadline: new Date(Date.now() + 300_000).toISOString(), edl: patched.edl,
      media: { masterUrl: `${folder}/master.mp4`, audioUrl: `${folder}/audio.wav` },
      outputUrl: store + exportKey(projectId, jobId),
    };
    const before = performance.now();
    await createRenderHandler(env)(job, { signal: never, send: async (event) => void events.push(event) }).catch(() => {});
    renderMs = Math.round(performance.now() - before);

    if (exported) {
      const file = path.join(directory, "export.mp4");
      await writeFile(file, exported);
      // Both caption pages, side by side, for a person to look at.
      const still = path.join(directory, "still.jpg");
      run("ffmpeg", [
        "-v", "error", "-i", file, "-vf", "select=eq(n\\,60)+eq(n\\,135),crop=1080:500:0:1130,scale=720:-2,tile=1x2",
        "-frames:v", "1", still,
      ]);
      picture = (await readFile(still)).toString("base64");
    }
  });
} catch (error) {
  problems.push(`export: ${error instanceof Error ? error.message : "failed"}`);
}
const ending = events.at(-1);
need(ending?.type === "succeeded" && ending.frames === frames, `export ended with ${JSON.stringify(ending)}`);

console.log(
  JSON.stringify({ problems, versions, fonts, files: files.length, frames, renderMs, totalMs: Math.round(performance.now() - started), exportBytes: exported?.length ?? 0, picture }),
);
