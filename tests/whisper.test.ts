// The lines are written by hand in the form FFmpeg's whisper filter uses. No
// model is needed, and nothing is downloaded.
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { alignWords, measure, percentile } from "../workers/media-worker/scripts/compare-speech.ts";
import { parseCloudEnv, parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { ProcessError, runProcess } from "../workers/media-worker/src/process.ts";
import { checkWhisper, transcribe } from "../workers/media-worker/src/stt/index.ts";
import { escapeFilterPath, parseLines, pcmOf, planWindows, toWords, whisperArguments } from "../workers/media-worker/src/stt/whisper.ts";

// Programs run for real unless a test answers in their place.
vi.mock("../workers/media-worker/src/process.ts", async (original) => {
  const real = await original<typeof import("../workers/media-worker/src/process.ts")>();
  return { ...real, runProcess: vi.fn(real.runProcess) };
});

const settings = Object.fromEntries(Object.entries(fakeEnv()).map(([name, value]) => [name, String(value)]));
const model = path.resolve("models", "ggml-test.bin");
const line = (start: number, end: number, text: string) =>
  `{"start":${start},"end":${end},"text":"${text}","language":"en"}\n`;
const words = (lines: string, durationMs = 10_000, windows = [{ fromMs: 0, toMs: durationMs }]) =>
  toWords(parseLines(lines), windows, durationMs).map((w) => [w.text, w.startMs, w.endMs]);

function wavOf(samples: Int16Array, rate = 16_000): Uint8Array<ArrayBuffer> {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return new Uint8Array(Buffer.concat([header, Buffer.from(samples.buffer)]));
}

describe("whisper answers", () => {
  it("reads lines whose text is not escaped", () => {
    const text = 'say "hi" \\o/';
    expect(parseLines(line(0, 500, text))).toEqual([{ start: 0, end: 500, text, language: "en" }]);
    expect(parseLines("")).toEqual([]);
  });

  it.each(["nonsense\n", line(0, 5, "a") + '{"start":5,"end":'])("refuses %j", (output) => {
    expect(() => parseLines(output)).toThrow("stt invalid_response");
  });

  it("drops sounds and silence marks, also over several words", () => {
    const lines = ["[Music]", "Hello", "(upbeat", "music)", "♪", "-", "there.", "*laughs*", "(so", "um"]
      .map((text, i) => line(i * 100, i * 100 + 100, text))
      .join("");
    expect(words(lines).map(([text]) => text)).toEqual(["Hello", "there.", "(so", "um"]);
  });

  it("puts overlapping and empty times in order", () => {
    const lines = line(100, 500, "a") + line(400, 400, "b") + line(400, 900, "c") + line(12_000, 12_100, "late");
    expect(words(lines)).toEqual([["a", 100, 500], ["b", 500, null], ["c", 501, 900]]);
  });

  it("shares a phrase's time between its words", () => {
    expect(words(line(100, 700, "one two three"))).toEqual([["one", 100, null], ["two", null, null], ["three", null, 700]]);
  });

  it("maps window times to the source and drops words from the filled silence", () => {
    const windows = [{ fromMs: 0, toMs: 28_000 }, { fromMs: 28_000, toMs: 40_000 }];
    const lines = line(1_000, 1_200, "a") + line(29_000, 29_500, "Thanks") + line(30_500, 30_800, "b") + line(45_000, 46_000, "you");
    expect(words(lines, 40_000, windows)).toEqual([["a", 1_000, 1_200], ["b", 28_500, 28_800]]);
  });
});

describe("whisper sound", () => {
  it("accepts only 16 kHz mono WAV", () => {
    expect(pcmOf(wavOf(new Int16Array([1, 2])))).toHaveLength(4);
    for (const bad of [wavOf(new Int16Array(2), 48_000), new Uint8Array([1, 2, 3])]) {
      expect(() => pcmOf(bad)).toThrow("stt rejected");
    }
  });

  it("cuts long sound in a pause near the end of each window", () => {
    const samples = new Int16Array(65 * 16_000).fill(1000);
    samples.fill(0, 27 * 16_000, 27.1 * 16_000);
    const windows = planWindows(pcmOf(wavOf(samples)));
    expect(windows[0]).toEqual({ fromMs: 0, toMs: 27_050 });
    expect(windows.at(-1)?.toMs).toBe(65_000);
    for (const [i, { fromMs, toMs }] of windows.entries()) {
      expect(toMs - fromMs).toBeLessThanOrEqual(30_000);
      expect(fromMs).toBe(windows[i - 1]?.toMs ?? 0);
    }
  });
});

describe("whisper arguments", () => {
  it("escapes a Windows path for both readings of the filtergraph", () => {
    expect(escapeFilterPath("C:\\m\\a.bin", "\\")).toBe("C\\\\:/m/a.bin");
    expect(escapeFilterPath("/m/it's [1],2;3.bin", "/")).toBe("/m/it\\\\\\'s \\[1\\]\\,2\\;3.bin");
  });

  it("asks for one word per line in windows of 30 s, in the job folder", () => {
    const args = whisperArguments({ FFMPEG_PATH: "ffmpeg", WHISPER_MODEL: model });
    const filter = args[args.indexOf("-af") + 1];
    expect(filter).toContain(`whisper=model=${escapeFilterPath(model)}:language=auto:queue=30:use_gpu=false:`);
    expect(filter).toContain("destination=words.jsonl:format=json:max_len=1");
    expect(args[args.indexOf("-i") + 1]).toBe("speech.pcm");
    expect(whisperArguments({ FFMPEG_PATH: "ffmpeg", WHISPER_MODEL: model, WHISPER_LANGUAGE: "hi", WHISPER_GPU: "true" }).join(" "))
      .toContain("language=hi:queue=30:use_gpu=true");
    expect(args).not.toContain("-filter_threads");
    const four = whisperArguments({ FFMPEG_PATH: "ffmpeg", WHISPER_MODEL: model, WHISPER_THREADS: 4 });
    expect(four[four.indexOf("-filter_threads") + 1]).toBe("4");
  });
});

describe("whisper settings", () => {
  it("needs an absolute model path when chosen", () => {
    expect(() => parseWorkerEnv({ ...settings, STT_PROVIDER: "whisper" })).toThrow("WHISPER_MODEL: missing");
    expect(() => parseWorkerEnv({ ...settings, WHISPER_MODEL: "ggml.bin" })).toThrow("WHISPER_MODEL: must be an absolute path");
    expect(parseWorkerEnv({ ...settings, STT_PROVIDER: "whisper", WHISPER_MODEL: model })).toMatchObject({ WHISPER_MODEL: model });
    for (const [name, value] of [["STT_PROVIDER", "other"], ["WHISPER_LANGUAGE", "en:x"], ["WHISPER_GPU", "yes"]] as const) {
      expect(() => parseWorkerEnv({ ...settings, [name]: value })).toThrow(`${name}:`);
    }
  });

  it("runs in the cloud, but not on a graphics card", () => {
    const cloud = {
      ...settings, NODE_ENV: "production", APP_ORIGIN: "https://app.example",
      STT_PROVIDER: "whisper", WHISPER_MODEL: model, WHISPER_FFMPEG_PATH: "/opt/whisper/bin/ffmpeg", WHISPER_THREADS: "4",
    };
    expect(parseCloudEnv(cloud)).toMatchObject({ STT_PROVIDER: "whisper", WHISPER_MODEL: model, WHISPER_THREADS: 4 });
    expect(() => parseCloudEnv({ ...cloud, WHISPER_GPU: "true" })).toThrow("WHISPER_GPU: must not be true");
    expect(() => parseCloudEnv({ ...cloud, WHISPER_THREADS: "0" })).toThrow("WHISPER_THREADS:");
  });
});

const help = spawnSync("ffmpeg", ["-hide_banner", "-h", "filter=whisper"], { encoding: "utf8" });
const hasFilter = help.stdout?.includes("Filter whisper") ?? false;

describe("whisper errors", () => {
  let folder = "";
  let broken = "";
  beforeAll(async () => {
    // Characters that a filtergraph treats specially.
    folder = await mkdtemp(path.join(os.tmpdir(), "whisper it's [a],b;c="));
    broken = path.join(folder, "ggml-broken.bin");
    await writeFile(broken, "not a model");
  });
  afterAll(() => rm(folder, { recursive: true, force: true }));

  const run = (changes: Record<string, string>, mode: "default" | "codemix" = "default", signal = new AbortController().signal) =>
    transcribe(parseWorkerEnv({ ...settings, ...changes }), "whisper", {
      wav: wavOf(new Int16Array(16_000)), durationMs: 1_000, mode, signal, jobId: "job",
    });

  it("names a missing setting, mode or model", async () => {
    await expect(run({})).rejects.toThrow("stt not_configured");
    await expect(run({ WHISPER_MODEL: model }, "codemix")).rejects.toThrow("stt unsupported_mode");
    await expect(run({ WHISPER_MODEL: model })).rejects.toThrow("stt no_model");
    await expect(run({}, "default", AbortSignal.abort())).rejects.toThrow("stt aborted");
  });

  it("names a missing FFmpeg", async () => {
    await expect(run({ WHISPER_MODEL: broken, FFMPEG_PATH: "no-such-ffmpeg" })).rejects.toThrow("stt unavailable");
  });

  // The real filter must get the whole path and name the model as the problem.
  it.skipIf(!hasFilter)("names a file that is no model", async () => {
    await expect(checkWhisper({ WHISPER_MODEL: broken, FFMPEG_PATH: "ffmpeg" })).resolves.toBe(broken);
    await expect(run({ WHISPER_MODEL: broken })).rejects.toThrow("stt bad_model");
  }, 60_000);
});

describe("whisper run", () => {
  const request = () => ({
    wav: wavOf(new Int16Array(16_000)), durationMs: 1_000, mode: "default" as const, signal: new AbortController().signal, jobId: "job",
  });
  const env = () => parseWorkerEnv({ ...settings, WHISPER_MODEL: path.resolve("package.json") });
  const help = async () => "Filter whisper";

  it("starts FFmpeg in the job folder and reads its lines", async () => {
    let folder = "";
    vi.mocked(runProcess).mockImplementationOnce(help).mockImplementationOnce(async (file, args, options) => {
      expect(file).toBe("ffmpeg");
      expect(args).toEqual(whisperArguments({ FFMPEG_PATH: "ffmpeg", WHISPER_MODEL: path.resolve("package.json") }));
      expect(options.env).toEqual({ OMP_WAIT_POLICY: "passive" });
      folder = options.cwd!;
      // One second, filled to a whole window.
      expect((await stat(path.join(folder, "speech.pcm"))).size).toBe(30 * 32_000);
      await writeFile(path.join(folder, "words.jsonl"), line(0, 400, "Um,") + line(400, 900, "hello."));
      return "";
    });
    const { transcript, raw } = await transcribe(env(), "whisper", request());
    expect(transcript).toMatchObject({ provider: "whisper", model: "package", mode: "default", providerRequestId: null });
    expect(transcript.words).toMatchObject([
      { text: "Um,", startMs: 0, endMs: 400, confidence: null, isFiller: true, timing: "measured" },
      { text: "hello.", startMs: 400, endMs: 900, isFiller: false },
    ]);
    expect(raw).toMatchObject({ windows: [{ fromMs: 0, toMs: 1_000 }] });
    await expect(stat(folder)).rejects.toThrow();
  });

  it("gives an empty transcript for silence", async () => {
    vi.mocked(runProcess).mockImplementationOnce(help).mockImplementationOnce(async (_file, _args, options) => {
      await writeFile(path.join(options.cwd!, "words.jsonl"), line(0, 900, "[BLANK]"));
      return "";
    });
    expect((await transcribe(env(), "whisper", request())).transcript.words).toEqual([]);
  });

  it.each(["timeout", "aborted"] as const)("passes on %s", async (code) => {
    vi.mocked(runProcess).mockImplementationOnce(help).mockRejectedValueOnce(new ProcessError(code));
    await expect(transcribe(env(), "whisper", request())).rejects.toThrow(`stt ${code}`);
  });

  it("does not take a failed transcription for silence", async () => {
    vi.mocked(runProcess).mockImplementationOnce(help).mockImplementationOnce(async (_file, _args, options) => {
      await writeFile(path.join(options.cwd!, "words.jsonl"), "");
      options.onErrors?.("[whisper] Failed to process audio with whisper.cpp");
      return "";
    });
    await expect(transcribe(env(), "whisper", request())).rejects.toThrow("stt unavailable");
  });

  it("names an FFmpeg without the filter", async () => {
    vi.mocked(runProcess).mockResolvedValueOnce("Unknown filter 'whisper'.");
    await expect(checkWhisper(env())).rejects.toThrow("stt no_whisper_filter");
  });
});

describe("the FFmpeg for whisper", () => {
  const file = path.resolve("package.json");
  it("can be another program than the one for everything else", async () => {
    vi.mocked(runProcess).mockClear().mockResolvedValueOnce("Filter whisper");
    await checkWhisper({ FFMPEG_PATH: "ffmpeg", WHISPER_FFMPEG_PATH: "whisper-ffmpeg", WHISPER_MODEL: file });
    expect(vi.mocked(runProcess).mock.calls[0]![0]).toBe("whisper-ffmpeg");
  });

  it.each([["8.1.4", false], ["n8.0", false], ["9.1", true], ["N-120000-gabcdef", true]])("version %s", async (version, isGood) => {
    vi.mocked(runProcess).mockImplementationOnce(async (_file, _args, options) => {
      options.onErrors?.(`ffmpeg version ${version} Copyright (c) the FFmpeg developers\n`);
      return "Filter whisper";
    });
    const checked = checkWhisper({ FFMPEG_PATH: "ffmpeg", WHISPER_MODEL: file });
    if (isGood) await expect(checked).resolves.toBe(file);
    else await expect(checked).rejects.toThrow("stt no_whisper_filter");
  });
});

describe("speech comparison", () => {
  const list = (text: string, starts: number[]) => text.split(" ").map((word, i) => ({ text: word, startMs: starts[i] ?? 0 }));

  it("counts changed, missing and extra words", () => {
    const result = alignWords(list("The cat sat on the mat.", []), list("the bat sat the mat now", []));
    expect([result.errors, result.words, result.pairs.length]).toEqual([3, 6, 4]);
    expect(alignWords(list("क्या है", []), list("क्या है?", [])).errors).toBe(0);
  });

  it("measures the starts of matching words", () => {
    expect(measure(list("a b c d", [0, 100, 200, 300]), list("a b x d", [10, 130, 900, 350]))).toEqual({
      wordErrorRate: 0.25, matched: 3, medianStartMs: 30, p95StartMs: 50,
    });
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2.5);
    expect(percentile([], 0.95)).toBeNull();
    expect(measure([], []).wordErrorRate).toBeNull();
  });
});
