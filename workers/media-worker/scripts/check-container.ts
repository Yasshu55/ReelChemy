// Checks the finished image from the inside: that everything is there, nothing
// private is, and Whisper and an export work without any network. Prints one JSON report.
// modal_app.py runs it with `modal run`.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { applyPatch, buildSchedule, compileInitialEdl } from "@reelchemy/edl";
import { parseWorkerEnv } from "../src/env.ts";
import { createMaster } from "../src/master.ts";
import { drawGraphic } from "../src/graphic/job.ts";
import { probeMedia } from "../src/probe.ts";
import { withJobDirectory } from "../src/process.ts";
import { BUNDLE_DIRECTORY, createRenderHandler, exportKey } from "../src/render.ts";
import { transcribe } from "../src/stt/index.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const problems: string[] = [];
const need = (ok: boolean, problem: string) => void (ok || problems.push(problem));
const run = (file: string, args: string[]) =>
  execFileSync(file, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const versions = {
  node: process.version,
  ffmpeg: run("ffmpeg", ["-version"]).split("\n")[0],
  ffprobe: run("ffprobe", ["-version"]).split("\n")[0],
  whisperFfmpeg: run(process.env.WHISPER_FFMPEG_PATH ?? "ffmpeg", ["-version"]).split("\n")[0],
};

// Fonts for captions. Without one, Chrome draws nothing and reports no error.
const scripts = {
  hi: "नमस्ते", ta: "வணக்கம்", te: "నమస్తే", kn: "ನಮಸ್ಕಾರ", ml: "നമസ്കാരം",
  bn: "নমস্কার", gu: "નમસ્તે", pa: "ਸਤ", or: "ନମସ୍କାର", en: "Hello",
};
need(run("fc-match", ["Inter", "family"]).includes("Inter"), "font Inter is missing");
const fonts: Record<string, string> = {};
for (const language of Object.keys(scripts)) {
  fonts[language] = run("fc-match", [`sans-serif:lang=${language}`, "family"]);
  need(run("fc-list", [`:lang=${language}`]) !== "", `no font for ${language}`);
}

for (const file of ["index.html", "drawing-runtime.js", ...["Manrope", "Caveat", "Anton"].map((name) => `public/fonts/${name}.ttf`)]) {
  need(existsSync(path.join(BUNDLE_DIRECTORY, file)), `missing: ${path.relative(root, path.join(BUNDLE_DIRECTORY, file))}`);
}
for (const file of ["apps", "tests", "docs", "HANDOFF.md", ".git", ".env.local", "workers/media-worker/dev", "workers/media-worker/node_modules/@remotion/bundler"]) {
  need(!existsSync(path.join(root, file)), `must not be in the image: ${file}`);
}

/** Our own files, without the packages that were installed. */
const ownFiles = (folder: string): string[] =>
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

const [projectId, jobId] = [crypto.randomUUID(), crypto.randomUUID()];
const env = parseWorkerEnv({
  RENDER_CONCURRENCY: process.env.RENDER_CONCURRENCY,
  APP_ORIGIN: "https://app.example",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_BUCKET: "offline",
  WORKER_DISPATCH_KEY: "a".repeat(43),
  WORKER_CALLBACK_KEY: "b".repeat(43),
  WHISPER_MODEL: process.env.WHISPER_MODEL,
  WHISPER_FFMPEG_PATH: process.env.WHISPER_FFMPEG_PATH,
  WHISPER_THREADS: process.env.WHISPER_THREADS,
});
const store = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${env.R2_BUCKET}/`;
const never = new AbortController().signal;

// Whisper really writes down 11 s of speech (John F. Kennedy, public domain).
const speech = { model: "", words: 0, ms: 0, text: "" };
try {
  const before = performance.now();
  const { transcript } = await transcribe(env, "whisper", {
    wav: new Uint8Array(await readFile("/opt/whisper/sample.wav")),
    durationMs: 11_000, mode: "default", signal: never, jobId: crypto.randomUUID(),
  });
  const { model, words } = transcript;
  Object.assign(speech, { model, words: words.length, ms: Math.round(performance.now() - before), text: words.map(({ text }) => text).join(" ") });
  const plain = speech.text.toLowerCase().replace(/[^a-z ]/g, "");
  need(plain.includes("ask not what your country can do for you"), `Whisper understood: ${speech.text}`);
  need(words.every(({ startMs, endMs }) => startMs < endMs && endMs <= 11_000), "Whisper's times are wrong");
} catch (error) {
  problems.push(`whisper: ${error instanceof Error ? error.message : "failed"}`);
}

// One graphic as a model would write it (SPEC.md §7.10), with everything that
// compiles, checks and draws it. Its browser has no way out of the machine.
let graphicMs = 0;
try {
  await withJobDirectory(async (directory) => {
    const before = performance.now();
    const source = 'import { useCurrentFrame } from "remotion";\nexport default function Drawing({ width, height }) { const frame = useCurrentFrame(); return <svg width={width} height={height}><circle cx={60 + frame} cy={60} r={40} fill="#D9480F" /></svg>; }';
    const colors = { background: "#FFFFFF", text: "#111111", muted: "#666666", accent: "#D9480F", line: "#DDDDDD", card: "#FFFFFF", second: "#222222" };
    const graphic = { width: 240, height: 120, durationInFrames: 10, colors, fonts: { main: "sans-serif", hand: "sans-serif", narrow: "sans-serif" }, words: [] };
    const result = await drawGraphic(env, { source, graphic, wantsFilm: true }, directory, never);
    need(result.ok && result.film !== null, `graphic: ${result.ok ? "no film" : `${result.code}, ${result.problems.join(" ")}`}`);
    graphicMs = Math.round(performance.now() - before);
  });
} catch (error) {
  problems.push(`graphic: ${error instanceof Error ? error.message : "failed"}`);
}

// One whole export with captions in every script.
const events: Record<string, unknown>[] = [];
let exported: Buffer | undefined;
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
      id: `w_${i}`, text, startMs: i * 500, endMs: i * 500 + 400, confidence: 1, isFiller: false, timing: "measured" as const,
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
        exported = Buffer.from(await (init.body as Blob).arrayBuffer());
        return new Response(null, { status: 200 });
      }
      const name = path.posix.basename(new URL(url).pathname);
      return new Response(new Uint8Array(media[name as keyof typeof media]));
    };
    const folder = `${store}derived/${projectId}/ingest`;
    const job = {
      jobId, projectId, kind: "render" as const, callbackUrl: "https://app.example/x",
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
  JSON.stringify({ problems, versions, fonts, speech, files: files.length, frames, renderMs, graphicMs, totalMs: Math.round(performance.now() - started), exportBytes: exported?.length ?? 0, picture }),
);
