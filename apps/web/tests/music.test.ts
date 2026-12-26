import { describe, expect, it } from "vitest";
import { addMusic, checkMusic, describeMusicFailure, needsNewMusic } from "../src/lib/asset-client.ts";
import { MAX_MUSIC_BYTES, musicTypeOf } from "../src/lib/asset-rules.ts";
import { MAX_MUSIC_BYTES as WORKER_MAX, MUSIC_TYPES } from "../../../workers/media-worker/src/music.ts";
import type { PutOptions } from "../src/lib/upload-client.ts";

// What the browser does with a piece of music. The server and the worker check
// everything again (tests/project-assets.test.ts).

const song = (name = "Song.MP3", bytes = 5) => new File([new Uint8Array(bytes)], name, { type: "application/whatever" });
const watch = () => ({ signal: new AbortController().signal, onProgress: () => undefined });

describe("a music file", () => {
  it("is known by its name, because browsers disagree about the type", () => {
    expect(["a.mp3", "a b.M4A", "x.y.wav"].map(musicTypeOf)).toEqual(["audio/mpeg", "audio/mp4", "audio/wav"]);
    expect(["a.ogg", "mp3", "a.mp3.exe", ""].map(musicTypeOf)).toEqual([null, null, null, null]);
    expect(checkMusic({ name: "a.ogg", size: 5 })).toBe("unsupported_type");
    expect(checkMusic({ name: "a.mp3", size: 0 })).toBe("empty");
    expect(checkMusic({ name: "a.mp3", size: MAX_MUSIC_BYTES })).toBeNull();
    expect(checkMusic({ name: "a.mp3", size: MAX_MUSIC_BYTES + 1 })).toBe("too_large");
    expect(MAX_MUSIC_BYTES).toBe(WORKER_MAX);
    expect(MUSIC_TYPES).toEqual(["audio/mpeg", "audio/mp4", "audio/wav"]);
  });

  it("goes up with the user's word and the type that was signed", async () => {
    const asked: [string, unknown][] = [];
    const puts: PutOptions[] = [];
    const apiFetch = async (path: string, init?: RequestInit) => {
      asked.push([path, init?.body ? JSON.parse(String(init.body)) : null]);
      return Response.json({ assetId: "a1", uploadUrl: "https://store.test/x" });
    };
    const put = async (options: PutOptions) => (puts.push(options), 200);
    expect(await addMusic({ apiFetch, put }, "p1", { file: song(), rightsConfirmed: true, ...watch() })).toBeNull();
    expect(asked).toEqual([
      ["/api/projects/p1/assets", { requestId: expect.any(String), contentType: "audio/mpeg", contentLength: 5, description: "Song.MP3", rightsConfirmed: true }],
      ["/api/projects/p1/assets/a1/process", null],
    ]);
    expect(puts).toMatchObject([{ url: "https://store.test/x", contentType: "audio/mpeg" }]);

    asked.length = 0;
    expect(await addMusic({ apiFetch, put }, "p1", { file: song("a.txt"), rightsConfirmed: true, ...watch() })).toBe("unsupported_type");
    expect(asked).toEqual([]);
    const full = async () => Response.json({ error: "too_much_music" }, { status: 409 });
    expect(describeMusicFailure(await addMusic({ apiFetch: full, put }, "p1", { file: song(), rightsConfirmed: true, ...watch() }))).toMatch(/one piece of music/);
  });

  it("is told apart from a picture when something is wrong", () => {
    expect(describeMusicFailure("music_silent")).toMatch(/Nothing can be heard/);
    expect(describeMusicFailure("asset_in_use")).not.toMatch(/picture/);
    expect(describeMusicFailure("something_new")).toMatch(/music could not be added/);
    expect([needsNewMusic("music_damaged"), needsNewMusic("asset_deadline"), needsNewMusic(null)]).toEqual([true, false, false]);
  });
});
