import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  downloadSource,
  MAX_SOURCE_BYTES,
  rawStoragePrefix,
} from "../workers/media-worker/src/download.ts";
import { probeMedia } from "../workers/media-worker/src/probe.ts";
import {
  runProcess,
  withJobDirectory,
} from "../workers/media-worker/src/process.ts";
import {
  declareWebmDuration,
  ffmpeg,
  makeClip,
  mediaTools,
} from "./fixtures/media.ts";

let folder: string;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-test-"));
});
afterAll(() => rm(folder, { recursive: true, force: true, maxRetries: 5 }));

const live = () => new AbortController().signal;
const probe = (file: string) => probeMedia(mediaTools, file, { signal: live() });
const node = (script: string, ...args: string[]): [string, string[]] => [
  process.execPath,
  ["-e", script, ...args],
];

describe("media checks", { timeout: 60_000 }, () => {
  it("measures a normal clip", async () => {
    const file = await makeClip(folder, "normal.mp4");
    expect(await probe(file)).toEqual({
      durationMs: 2_000,
      video: { index: 0, width: 90, height: 160, rotation: 0, color: "sd" },
      audio: { index: 1 },
    });
  });

  it.each(["mp4", "mov", "webm"])("accepts 5 minutes of %s", async (type) => {
    const file = await makeClip(folder, `five-minutes.${type}`, { seconds: 300, fps: 5 });
    expect((await probe(file)).durationMs).toBe(300_000);
  });

  it.each([
    [301, true],
    [305, true],
    [306, false],
  ])("rejects %i s, decoding it: %s", async (seconds, decodes) => {
    const file = await makeClip(folder, `long-${seconds}.mp4`, { seconds, fps: 5 });
    const run = vi.fn(runProcess);
    await expect(
      probeMedia(mediaTools, file, { signal: live(), run }),
    ).rejects.toMatchObject({ code: "too_long" });
    const programs = run.mock.calls.map(([program]) => program);
    expect(programs.includes(mediaTools.FFMPEG_PATH)).toBe(decodes);
  });

  it("trusts decoded frames over a false or missing duration", async () => {
    const long = await makeClip(folder, "claims-5.webm", { seconds: 301, fps: 5 });
    await declareWebmDuration(long, 5);
    await expect(probe(long)).rejects.toMatchObject({ code: "too_long" });

    const short = await makeClip(folder, "claims-50.webm");
    await declareWebmDuration(short, 50);
    expect((await probe(short)).durationMs).toBe(2_000);

    const unknown = await makeClip(folder, "live.webm", {
      output: ["-live", "1"],
    });
    expect((await probe(unknown)).durationMs).toBe(2_000);
  });

  it("measures sound that goes on after the picture", async () => {
    const clip = (seconds: number, audioSeconds: number) =>
      makeClip(folder, `sound-${audioSeconds}.webm`, { seconds, audioSeconds });
    const three = await probe(await clip(1, 3));
    expect(Math.abs(three.durationMs - 3_000)).toBeLessThan(25);
    const hidden = await clip(1, 301);
    await declareWebmDuration(hidden, 1);
    await expect(probe(hidden)).rejects.toMatchObject({ code: "too_long" });
  });

  it("requires both a picture and sound", async () => {
    const silent = await makeClip(folder, "no-audio.mp4", { audio: false });
    await expect(probe(silent)).rejects.toMatchObject({ code: "no_audio" });
    const blind = await makeClip(folder, "no-video.mp4", { video: false });
    await expect(probe(blind)).rejects.toMatchObject({ code: "no_video" });

    const cover = path.join(folder, "cover.png");
    await ffmpeg(["-f", "lavfi", "-i", "color=size=64x64", "-frames:v", "1", cover]);
    const song = path.join(folder, "song.mp4");
    await ffmpeg([
      ...["-i", blind, "-i", cover, "-map", "0", "-map", "1", "-c", "copy"],
      ...["-disposition:v", "attached_pic", song],
    ]);
    await expect(probe(song)).rejects.toMatchObject({ code: "no_video" });
  });

  it("rejects pictures over 4K and too many frames", async () => {
    const wide = await makeClip(folder, "wide.mp4", {
      seconds: 0.2,
      size: "4100x64",
    });
    await expect(probe(wide)).rejects.toMatchObject({
      code: "too_large_picture",
    });
    const fast = await makeClip(folder, "fast.mp4", {
      seconds: 73,
      fps: 1_000,
      size: "16x16",
    });
    await expect(probe(fast)).rejects.toMatchObject({ code: "too_many_frames" });
  });

  it("reports the rotation of a phone video", async () => {
    const flat = await makeClip(folder, "flat.mp4", { size: "160x90" });
    const turned = path.join(folder, "turned.mov");
    await ffmpeg(["-display_rotation", "90", "-i", flat, "-c", "copy", turned]);
    const { video } = await probe(turned);
    expect(video).toMatchObject({ width: 160, height: 90 });
    expect(Math.abs(video.rotation)).toBe(90);
  });

  it("rejects files that are not intact video, whatever their name", async () => {
    const good = await readFile(await makeClip(folder, "intact.mp4"));
    const scrambled = Buffer.from(good);
    const media = scrambled.indexOf("mdat") + 4;
    const end = Math.max(scrambled.indexOf("moov") - 4, media);
    scrambled.fill(0xa5, media, end);
    const files: Record<string, string | Buffer> = {
      "text.mp4": "not a video",
      "empty.mp4": "",
      // The index comes last, so half a file has none.
      "half.mp4": good.subarray(0, good.length / 2),
      "scrambled.mp4": scrambled,
      "playlist.mp4": `#EXTM3U\n#EXTINF:1,\nfile:${folder}/intact.mp4\n#EXT-X-ENDLIST\n`,
      "concat.mp4": `ffconcat version 1.0\nfile intact.mp4\n`,
    };
    for (const [name, content] of Object.entries(files)) {
      const file = path.join(folder, name);
      await writeFile(file, content);
      const error = await probe(file).then(
        () => null,
        (reason: { code: string }) => reason,
      );
      expect(["unsupported_media", "damaged_media"], name).toContain(
        error?.code,
      );
    }
  });

  it("treats shell characters in a path as plain text", async () => {
    const strange = path.join(folder, "a & echo $(x) `y` ; %PATH% 'z' ^ !");
    await mkdir(strange);
    const file = path.join(strange, "-i input & calc.mp4");
    await rename(await makeClip(folder, "plain.mp4"), file);
    expect((await probe(file)).durationMs).toBe(2_000);
  });

  it("does not blame the file when a check is stopped", async () => {
    const file = await makeClip(folder, "stopped.mp4");
    const signal = AbortSignal.abort();
    await expect(probeMedia(mediaTools, file, { signal })).rejects.toMatchObject(
      { name: "ProcessError", code: "aborted" },
    );
    const missing = { ...mediaTools, FFPROBE_PATH: "no-such-program" };
    await expect(
      probeMedia(missing, file, { signal: live() }),
    ).rejects.toMatchObject({ name: "ProcessError", code: "not_found" });
  });
});

describe("processes", { timeout: 20_000 }, () => {
  it("passes arguments literally and hides the worker's secrets", async () => {
    vi.stubEnv("WORKER_CALLBACK_KEY", "secret");
    const hostile = ['"; calc', "$(whoami)", "a|b&c", "%PATH%", "*", ""];
    const [file, args] = node(
      "console.log(JSON.stringify([process.argv.slice(1), Object.keys(process.env)]))",
      ...hostile,
    );
    const output = await runProcess(file, args, { timeoutMs: 10_000 });
    vi.unstubAllEnvs();
    const [received, names] = JSON.parse(output) as [string[], string[]];
    expect(received).toEqual(hostile);
    expect(names).not.toContain("WORKER_CALLBACK_KEY");
    expect(names.map((name) => name.toUpperCase())).toContain("PATH");
  });

  it("kills a program on timeout, abort or too much output", async () => {
    const [file, wait] = node("setInterval(() => {}, 1000)");
    const started = Date.now();
    await expect(
      runProcess(file, wait, { timeoutMs: 300 }),
    ).rejects.toMatchObject({ code: "timeout" });
    const signal = AbortSignal.timeout(300);
    await expect(
      runProcess(file, wait, { timeoutMs: 10_000, signal }),
    ).rejects.toMatchObject({ code: "aborted" });
    const [, flood] = node("setInterval(() => console.log('x'.repeat(1e4)))");
    await expect(
      runProcess(file, flood, { timeoutMs: 10_000, maxOutputBytes: 5e4 }),
    ).rejects.toMatchObject({ code: "output_too_large" });
    expect(Date.now() - started).toBeLessThan(8_000);
  });

  it("reports a failing program with the end of its error output", async () => {
    const [file, args] = node("console.error('why'); process.exit(3)");
    await expect(
      runProcess(file, args, { timeoutMs: 10_000 }),
    ).rejects.toMatchObject({ code: "failed", stderr: "why\n" });
  });

  it("deletes the job folder after success, failure and a kill", async () => {
    const folders: string[] = [];
    const work = (then: (folder: string) => Promise<unknown>) =>
      withJobDirectory(async (directory) => {
        folders.push(directory);
        await writeFile(path.join(directory, "file"), "x");
        return then(directory);
      });
    expect(await work(async () => "done")).toBe("done");
    await expect(work(() => Promise.reject(new Error("no")))).rejects.toThrow();
    const [file, args] = node(
      "require('fs').openSync(process.argv[1], 'a'); setInterval(() => {}, 1000)",
    );
    await expect(
      work((directory) =>
        runProcess(file, [...args, path.join(directory, "file")], {
          timeoutMs: 500,
        }),
      ),
    ).rejects.toMatchObject({ code: "timeout" });
    expect(folders).toHaveLength(3);
    expect(folders.some((directory) => existsSync(directory))).toBe(false);
  });
});

describe("download", { timeout: 20_000 }, () => {
  const content = Buffer.from("video bytes");
  const etag = '"abc123"';
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });

  /** Runs a storage server, downloads from it and returns what was stored. */
  async function download(
    respond: RequestListener,
    changes: { bytes?: number; etag?: string; url?: string; signal?: AbortSignal } = {},
  ) {
    const listener = vi.fn(respond);
    const server = createServer(listener);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    cleanups.push(() => {
      server.close();
      server.closeAllConnections();
    });
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    let directory = "";
    const result = await withJobDirectory(async (created) => {
      directory = created;
      const file = path.join(created, "source");
      await downloadSource(
        {
          url: changes.url ?? `${origin}/bucket/raw/u/p.mp4?X-Amz-Signature=s`,
          etag: changes.etag ?? etag,
          bytes: changes.bytes ?? content.length,
        },
        file,
        {
          allowedPrefix: `${origin}/bucket/raw/`,
          signal: changes.signal ?? live(),
        },
      );
      expect((await stat(file)).size).toBe(content.length);
      return readFile(file);
    }).then(
      (bytes) => ({ bytes, code: undefined }),
      (error: { code: string; message: string }) => {
        expect(error.message).not.toContain("Signature");
        return { bytes: undefined, code: error.code };
      },
    );
    expect(existsSync(directory)).toBe(false);
    return { ...result, calls: listener.mock.calls.length };
  }
  /** Storage holding one version, as R2 behaves with If-Match. */
  const storage =
    (current = etag): RequestListener =>
    (request, response) => {
      const match = request.headers["if-match"] === current;
      response.writeHead(match ? 200 : 412, {
        etag: current,
        ...(match ? { "content-length": content.length } : {}),
      });
      response.end(match ? content : undefined);
    };

  it("stores the exact version that was checked", async () => {
    expect((await download(storage())).bytes).toEqual(content);
  });

  it("refuses a file replaced after the check", async () => {
    expect((await download(storage('"newer"'))).code).toBe("source_changed");
    // A server that ignores If-Match must not get past the check either.
    const ignores: RequestListener = (_request, response) => {
      response.writeHead(200, { etag: '"newer"' });
      response.end(content);
    };
    expect((await download(ignores)).code).toBe("source_changed");
  });

  it("stops at the expected size", async () => {
    const endless: RequestListener = (_request, response) => {
      response.writeHead(200, { etag });
      const timer = setInterval(() => response.write(Buffer.alloc(65_536)), 1);
      response.on("close", () => clearInterval(timer));
    };
    expect((await download(endless)).code).toBe("size_mismatch");
    const short: RequestListener = (_request, response) => {
      response.writeHead(200, { etag });
      response.end("vid");
    };
    expect((await download(short)).code).toBe("size_mismatch");
    expect((await download(storage(), { bytes: 5 })).code).toBe("size_mismatch");
  });

  it("names expired, missing and failed downloads", async () => {
    const answer = async (status: number) =>
      (
        await download((_request, response) => {
          response.writeHead(status, { location: "https://evil.example/" });
          response.end();
        })
      ).code;
    expect(await answer(403)).toBe("url_expired");
    expect(await answer(404)).toBe("source_missing");
    expect(await answer(500)).toBe("download_failed");
    // Redirects are never followed.
    expect(await answer(302)).toBe("download_failed");
    const cut: RequestListener = (_request, response) => {
      response.writeHead(200, { etag, "content-length": content.length });
      response.write("vi");
      setTimeout(() => response.destroy(), 20);
    };
    expect((await download(cut)).code).toBe("download_failed");
  });

  it("stops when the job is aborted", async () => {
    const stalled: RequestListener = (_request, response) => {
      response.writeHead(200, { etag });
      response.write("vi");
    };
    const signal = AbortSignal.timeout(200);
    expect((await download(stalled, { signal })).code).toBe("aborted");
  });

  it("contacts only raw uploads in our own bucket", async () => {
    const prefix = rawStoragePrefix({
      R2_ACCOUNT_ID: "a".repeat(32),
      R2_BUCKET: "bucket",
    });
    expect(prefix).toBe(
      `https://${"a".repeat(32)}.r2.cloudflarestorage.com/bucket/raw/`,
    );
    const source = { etag, bytes: 1 };
    for (const url of [
      "http://169.254.169.254/latest",
      "file:///etc/passwd",
      "not a url",
      prefix.replace("https:", "http:") + "a.mp4",
      prefix.replace("bucket/raw", "other/raw") + "a.mp4",
      `${prefix}../derived/a.mp4`,
      `${prefix}%2e%2e/derived/a.mp4`,
      prefix.replace("https://", "https://x@evil.example/"),
      prefix.replace(".com/", ".com.evil.example/") + "a.mp4",
    ]) {
      await expect(
        downloadSource({ ...source, url }, path.join(folder, "x"), {
          allowedPrefix: prefix,
          signal: live(),
        }),
      ).rejects.toMatchObject({ code: "url_not_allowed" });
    }
  });

  it("rejects bad sizes and ETags without a request", async () => {
    for (const changes of [
      { bytes: 0 },
      { bytes: 1.5 },
      { bytes: MAX_SOURCE_BYTES + 1 },
      { etag: "*" },
      { etag: "" },
    ]) {
      const { code, calls } = await download(storage(), changes);
      expect([code, calls]).toEqual(["invalid_source", 0]);
    }
  });
});
