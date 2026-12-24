// Pictures of a project, from the signed upload to a saved edit. Uses the real
// worker job and FFmpeg. Storage is a map, so nothing leaves this machine.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { createStock } from "../apps/web/src/db/assets.ts";
import { projectAssets, projects } from "../apps/web/src/db/schema.ts";
import {
  addAsset,
  pictureKey,
  processAsset,
  receiveAssetEvent,
  removeAsset,
} from "../apps/web/src/lib/assets.ts";
import type { ImageTicket } from "../apps/web/src/lib/asset-rules.ts";
import { respond } from "../apps/web/src/lib/http.ts";
import { presign } from "../apps/web/src/lib/r2.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { patchOf } from "../apps/web/tests/history.ts";
import { createTestDb } from "../apps/web/tests/pglite.ts";
import { renderTools } from "../apps/web/tests/render.ts";
import type { EdlOperation } from "../packages/edl/src/index.ts";
import { createAssetHandler, normalizePicture, pictureKey as workerKey } from "../workers/media-worker/src/asset.ts";
import { parseWorkerEnv } from "../workers/media-worker/src/env.ts";
import { readPicture } from "../workers/media-worker/src/picture.ts";
import { probeMedia } from "../workers/media-worker/src/probe.ts";
import type { Job } from "../workers/media-worker/src/run.ts";
import { ffmpeg, mediaTools } from "./fixtures/media.ts";

vi.setConfig({ testTimeout: 30_000 });

const env = fakeEnv();
const worker = parseWorkerEnv({
  NODE_ENV: "test",
  ...mediaTools,
  APP_ORIGIN: env.APP_ORIGIN,
  R2_ACCOUNT_ID: env.R2_ACCOUNT_ID,
  R2_BUCKET: env.R2_BUCKET,
  WORKER_DISPATCH_KEY: env.WORKER_DISPATCH_KEY,
  WORKER_CALLBACK_KEY: env.WORKER_CALLBACK_KEY,
});
const { client, db } = await createTestDb();
const tools = renderTools(env, db);
const { readyProject, newUser, show, edit } = tools;

/* -------------------------------- Pictures -------------------------------- */

let folder = "";
let png: Buffer;
let jpeg: Buffer;
/** Too large, too long, with sound, and at another frame rate. */
let clip: Buffer;
beforeAll(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), "reelchemy-assets-"));
  // Left half red, right half blue, so that a turn can be seen.
  const picture = ["-f", "lavfi", "-i", "color=red:s=60x40", "-f", "lavfi", "-i", "color=blue:s=60x40", "-filter_complex", "hstack", "-frames:v", "1"];
  const film = path.join(folder, "film.mp4");
  await ffmpeg(["-f", "lavfi", "-i", "color=blue:s=2560x1440:r=10:d=9", "-f", "lavfi", "-i", "sine=d=9", "-c:v", "libx264", "-preset", "ultrafast", "-shortest", film]);
  clip = await readFile(film);
  const files = ["a.png", "a.jpg"].map((name) => path.join(folder, name)) as [string, string];
  await Promise.all([ffmpeg([...picture, files[0]]), ffmpeg([...picture, "-q:v", "2", files[1]])]);
  [png, jpeg] = await Promise.all([readFile(files[0]), readFile(files[1])]);
});
afterAll(async () => {
  await rm(folder, { recursive: true, force: true });
  await client.close();
});

/** A JPEG as a phone writes it: turned, with the place it was taken. */
function withExif(file: Buffer, orientation: number): Buffer {
  const tiff = Buffer.alloc(26);
  tiff.write("II*\0", "latin1");
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0112, 10);
  tiff.writeUInt16LE(3, 12);
  tiff.writeUInt32LE(1, 14);
  tiff.writeUInt16LE(orientation, 18);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff, Buffer.from("SECRET-PLACE")]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([file.subarray(0, 2), head, body, file.subarray(2)]);
}
/** Adds a chunk right after the header of a PNG. The checksum is not needed. */
function withChunk(file: Buffer, name: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length);
  head.write(name, 4, "latin1");
  return Buffer.concat([file.subarray(0, 33), head, body, Buffer.alloc(4), file.subarray(33)]);
}
function claiming(width: number, height: number): Buffer {
  const file = Buffer.from(png);
  file.writeUInt32BE(width, 16);
  file.writeUInt32BE(height, 20);
  return file;
}
const code = (file: Buffer) => {
  try {
    return readPicture(file);
  } catch (error) {
    return (error as { code: string }).code;
  }
};
/** The color of one pixel, as letters. */
async function colorAt(file: string, x: number, y: number) {
  const output = path.join(folder, `${randomUUID()}.rgb`);
  await ffmpeg(["-i", file, "-vf", `crop=1:1:${x}:${y},format=rgb24`, "-f", "rawvideo", output]);
  const [r = 0, g = 0, b = 0] = await readFile(output);
  return r > 180 && g < 80 && b < 80 ? "red" : b > 180 && r < 80 && g < 80 ? "blue" : `${r},${g},${b}`;
}

it("reads type and size before anything is decoded", () => {
  expect(code(png)).toEqual({ type: "image/png", width: 120, height: 40, orientation: 1 });
  expect(code(jpeg)).toEqual({ type: "image/jpeg", width: 120, height: 40, orientation: 1 });
  expect(code(withExif(jpeg, 6))).toMatchObject({ width: 120, height: 40, orientation: 6 });
  expect(code(withExif(jpeg, 99))).toMatchObject({ orientation: 1 });

  for (const text of ["GIF89a", "<svg xmlns='http://www.w3.org/2000/svg'/>", "RIFF0000WEBP", "%PDF-1.7", ""]) {
    expect(code(Buffer.from(text)), text).toBe("unsupported");
  }
  // A few bytes that claim to be billions of pixels.
  expect(code(claiming(60_000, 60_000))).toBe("too_large");
  expect(code(claiming(8_193, 10))).toBe("too_large");
  expect(code(claiming(8_000, 5_001))).toBe("too_large");
  expect(code(claiming(8_000, 5_000))).toMatchObject({ width: 8_000 });
  expect(code(claiming(0, 10))).toBe("damaged");
  expect(code(png.subarray(0, 20))).toBe("damaged");
  expect(code(jpeg.subarray(0, 30))).toBe("damaged");
  expect(code(withChunk(png, "acTL", Buffer.alloc(8)))).toBe("animated");
});

it("turns pictures upright, limits their size and drops what the camera wrote", async () => {
  const run = async (file: Buffer, name = randomUUID()) => {
    const [source, output] = [path.join(folder, name), path.join(folder, `${name}.out`)];
    await writeFile(source, file);
    const size = await normalizePicture(worker, readPicture(file), source, output, new AbortController().signal);
    return { ...size, output, bytes: await readFile(output) };
  };
  // Where red, the left half, ends up: [width, height, color at the start, color at the end].
  const turned = await Promise.all(
    [1, 2, 3, 4, 5, 6, 7, 8].map(async (orientation) => {
      const { width, height, output, bytes } = await run(withExif(jpeg, orientation));
      expect(bytes.includes("SECRET-PLACE")).toBe(false);
      expect(bytes.includes("Exif")).toBe(false);
      const wide = width > height;
      const ends = [await colorAt(output, 8, 8), await colorAt(output, wide ? 110 : 8, wide ? 8 : 110)];
      return [width, height, ...ends];
    }),
  );
  expect(turned).toEqual([
    [120, 40, "red", "blue"],
    [120, 40, "blue", "red"],
    [120, 40, "blue", "red"],
    [120, 40, "red", "blue"],
    [40, 120, "red", "blue"],
    [40, 120, "red", "blue"],
    [40, 120, "blue", "red"],
    [40, 120, "blue", "red"],
  ]);

  const secret = deflateSync("SECRET-PLACE");
  const noted = withChunk(withChunk(png, "tEXt", Buffer.from("Comment\0SECRET-PLACE")), "iCCP", Buffer.concat([Buffer.from("p\0\0"), secret]));
  const clean = await run(noted);
  expect(clean.bytes.subarray(1, 4).toString()).toBe("PNG");
  for (const name of ["tEXt", "iCCP", "eXIf", "zTXt", "iTXt", "SECRET"]) expect(clean.bytes.includes(name), name).toBe(false);

  const huge = path.join(folder, "huge.png");
  await ffmpeg(["-f", "lavfi", "-i", "color=red:s=4000x1000", "-frames:v", "1", huge]);
  expect(await run(await readFile(huge))).toMatchObject({ width: 2160, height: 540 });

  // Transparent parts stay so.
  const clear = path.join(folder, "clear.png");
  await ffmpeg(["-f", "lavfi", "-i", "color=red@0.0:s=20x20,format=rgba", "-frames:v", "1", clear]);
  const kept = await run(await readFile(clear));
  expect(kept.bytes[25]).toBe(6); // color type: RGB with alpha

  const broken = Buffer.concat([png.subarray(0, 60), Buffer.alloc(200, 7)]);
  await expect(run(broken)).rejects.toMatchObject({ code: "damaged" });
});

/* --------------------------------- Routes --------------------------------- */

const STORE = `https://${env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
let stored: Map<string, { body: Buffer; type: string; etag: string }>;
let dispatched: (Job & { deadline: string; assetId: string })[] = [];
let onDispatch: () => number;
beforeEach(() => {
  stored = new Map();
  dispatched = [];
  onDispatch = () => 202;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.origin === env.WORKER_ORIGIN) {
      dispatched.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: onDispatch() });
    }
    if (url.pathname === "/api/webhooks/worker/asset") {
      return respond(() => receiveAssetEvent(new Request(url, init as RequestInit), { env, db }));
    }
    if (url.host === "cdn.coverr.co") {
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      return url.pathname.endsWith("/moved.mp4")
        ? new Response(null, { status: 302, headers: { location: "https://evil.example/a.mp4" } })
        : new Response(new Uint8Array(clip), { headers: { "content-length": String(clip.length) } });
    }
    expect(url.origin).toBe(STORE);
    const headers = new Headers(init?.headers);
    // Storage refuses a request without the headers that were signed.
    for (const name of url.searchParams.get("X-Amz-SignedHeaders")!.split(";")) {
      if (name !== "host" && name !== "content-length") expect(headers.has(name), name).toBe(true);
    }
    const object = stored.get(url.pathname);
    if (init?.method === "PUT") {
      if (headers.get("if-none-match") === "*" && object) return new Response(null, { status: 412 });
      const body = Buffer.from(await new Response(init.body).arrayBuffer());
      stored.set(url.pathname, { body, type: headers.get("content-type") ?? "", etag: `"${randomUUID()}"` });
      return new Response(null);
    }
    if (!object) return new Response(null, { status: 404 });
    if (headers.has("if-match") && headers.get("if-match") !== object.etag) return new Response(null, { status: 412 });
    return new Response(init?.method === "HEAD" ? null : new Uint8Array(object.body), {
      headers: { etag: object.etag, "content-length": String(object.body.length), "last-modified": new Date().toUTCString() },
    });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  tools.reset();
});

type Project = Awaited<ReturnType<typeof readyProject>>;
interface Call {
  method?: string;
  body?: unknown;
  origin?: string;
  cookie?: string;
}

async function call(project: Pick<Project, "id" | "user">, rest: string, { method = "POST", body = {}, origin = env.APP_ORIGIN, cookie = project.user.cookie }: Call = {}) {
  const request = new Request(`${env.APP_ORIGIN}/api/projects/${project.id}/assets${rest}`, {
    method, headers: { origin, cookie }, body: JSON.stringify(body),
  });
  const [, id = "", action] = rest.split("/");
  const response = await respond(() =>
    action ? processAsset(request, project.id, id, { env, db })
    : id ? removeAsset(request, project.id, id, { env, db })
    : addAsset(request, project.id, { env, db }),
  );
  const answer = (await response.json()) as Partial<ImageTicket> & { error?: string };
  return { ...answer, status: response.status };
}
const details = (file: Buffer, contentType = "image/png") => ({
  requestId: randomUUID() as string, contentType, contentLength: file.length, description: "The paper invoices on my desk",
});
const start = (project: Project, id: string) => call(project, `/${id}/process`);
const remove = (project: Project, id: string) => call(project, `/${id}`, { method: "DELETE" });
const rowOf = async (id: string) => (await db.select().from(projectAssets).where(eq(projectAssets.id, id)))[0]!;
const assetsOf = async (project: Project) => (await show(project)).body.assets;

async function upload(project: Project, file: Buffer, contentType = "image/png") {
  const { status, assetId, uploadUrl } = await call(project, "", { body: details(file, contentType) });
  expect(status).toBe(200);
  await fetch(uploadUrl!, { method: "PUT", headers: { "content-type": contentType }, body: new Uint8Array(file) });
  return assetId!;
}
/** What the worker does with the newest job. */
async function work(changes: object = {}) {
  const job = { ...dispatched.at(-1)!, ...changes } as Job;
  const send = async (event: object) => {
    const body = Buffer.from(JSON.stringify({ ...event, jobId: job.jobId }));
    const url = new URL(job.callbackUrl);
    const headers = signedHeaders(env.WORKER_CALLBACK_KEY, { method: "POST", path: url.pathname, jobId: job.jobId, body });
    const response = await fetch(url, { method: "POST", headers, body });
    if (!response.ok) throw new Error(`callback ${response.status}`);
  };
  await createAssetHandler(worker)(job, { signal: AbortSignal.timeout(20_000), send }).catch(() => {});
}
async function readyAsset(project: Project, file = png, type = "image/png") {
  const id = await upload(project, file, type);
  expect(await start(project, id)).toMatchObject({ status: 202 });
  await work();
  return id;
}
/** A scene must last a second, so it also needs the first word. */
const sceneWith = (assetId: string): EdlOperation[] => [{ op: "toggle_words_deleted", wordIds: ["w_0001"], deleted: false }, {
  op: "add_scene",
  scene: {
    firstWordId: "w_0001", lastWordId: "w_0002", purpose: "Show the invoices", layout: "split",
    framing: { move: "hold", wordId: null }, heading: null,
    elements: [{ kind: "asset", version: 1, assetId, treatment: "card" }], reveals: [], returnsTo: null,
  },
}];

it("agrees with the worker on where a picture is stored", () => {
  for (const type of ["image/png", "image/jpeg", "video/mp4"] as const) expect(pictureKey("p", "j", type)).toBe(workerKey("p", "j", type));
});

it("takes a picture from the upload into a saved edit and its export", async () => {
  const project = await readyProject();
  const id = await upload(project, withExif(jpeg, 6), "image/jpeg");
  expect(await assetsOf(project)).toMatchObject([{ id, status: "uploading", url: null, description: "The paper invoices on my desk" }]);
  expect(await start(project, id)).toMatchObject({ status: 202 });
  expect(await assetsOf(project)).toMatchObject([{ status: "processing" }]);
  expect(JSON.stringify(dispatched)).not.toMatch(/description|invoices/);
  await work();

  const [view] = await assetsOf(project);
  expect(view).toEqual({
    id, status: "ready", description: "The paper invoices on my desk", errorCode: null,
    width: 40, height: 120, durationMs: null, origin: "upload", credit: null, sourceUrl: null, isRemoved: false, url: expect.stringContaining("/picture.jpg?"),
  });
  const picture = Buffer.from(await (await fetch(view!.url!)).arrayBuffer());
  expect(readPicture(picture)).toMatchObject({ width: 40, height: 120, orientation: 1 });
  expect((await show(project)).text).not.toMatch(/rawKey|raw\//);

  const row = await rowOf(id);
  expect(row.rawKey).toBe(`raw/${project.user.id}/${project.id}/${id}.jpg`);
  expect(await tools.runsOfJob(row.jobId!)).toMatchObject([{ stage: "asset", provider: "ffmpeg", status: "success", retryCount: 0 }]);
  // Starting it again changes nothing.
  expect(await start(project, id)).toMatchObject({ status: 202 });
  expect(dispatched).toHaveLength(1);

  expect(await edit(project, patchOf(...sceneWith(id)))).toMatchObject({ status: 200 });
  const head = await tools.head(project.id);
  const job = await tools.startJob(project, { versionId: head });
  expect(job.assets).toEqual([
    { assetId: id, contentType: "image/jpeg", width: 40, height: 120, durationMs: null, bytes: picture.length, url: expect.stringContaining("/picture.jpg?") },
  ]);

  // It is in use, so it stays. Without the scene it can go, and undo still shows it.
  expect(await remove(project, id)).toMatchObject({ status: 409, error: "asset_in_use" });
  await tools.move(project, "undo");
  expect(await remove(project, id)).toMatchObject({ status: 200 });
  expect(await remove(project, id)).toMatchObject({ status: 200 });
  expect(await tools.move(project, "redo")).toMatchObject({ status: 200 });
  expect(await assetsOf(project)).toMatchObject([{ id, isRemoved: true, url: expect.any(String) }]);
  expect(await tools.start(project, { versionId: head })).toMatchObject({ status: 202 });
});

it("makes a clip from a library fit the video", async () => {
  const project = await readyProject();
  const fetchClip = async (fileUrl: string) => {
    const [id, jobId] = [randomUUID(), randomUUID()];
    const deadline = new Date(Date.now() + 60_000);
    const stock = {
      id, jobId, deadline, userId: project.user.id, projectId: project.id, contentType: "video/mp4" as const, fileUrl,
      description: "typing on laptop", credit: "Videos by Coverr (coverr.co)", sourceUrl: "https://coverr.co/videos/x",
    };
    expect(await createStock(db, stock)).toBe(true);
    expect(await createStock(db, stock)).toBe(false);
    const outputUrl = await presign(env, {
      method: "PUT", key: pictureKey(project.id, jobId, "video/mp4"), expiresInSeconds: 60,
      headers: { "content-type": "video/mp4", "if-none-match": "*" },
    });
    await work({
      jobId, projectId: project.id, assetId: id, contentType: "video/mp4", stockUrl: fileUrl, outputUrl,
      callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/asset`, deadline: deadline.toISOString(),
    });
    return id;
  };
  const id = await fetchClip("https://cdn.coverr.co/videos/a/1080p.mp4?download=true");
  expect(await rowOf(id)).toMatchObject({ status: "ready", width: 1920, height: 1080, durationMs: 8_000, origin: "stock" });
  const [view] = await assetsOf(project);
  expect(view).toMatchObject({ id, origin: "stock", credit: "Videos by Coverr (coverr.co)", url: expect.stringContaining("/clip.mp4?") });
  const file = path.join(folder, "made.mp4");
  await writeFile(file, Buffer.from(await (await fetch(view!.url!)).arrayBuffer()));
  expect(await probeMedia(worker, file, { signal: AbortSignal.timeout(20_000) }).catch((error: { code: string }) => error.code)).toBe("no_audio");

  // Another host, plain HTTP, a redirect, and a file that is no video.
  for (const url of ["https://evil.example/a.mp4", "http://cdn.coverr.co/a.mp4", "https://cdn.coverr.co/moved.mp4"]) {
    expect(await rowOf(await fetchClip(url)), url).toMatchObject({ status: "failed" });
  }
  clip = Buffer.from("not a video");
  const broken = await fetchClip("https://cdn.coverr.co/videos/b/1080p.mp4");
  expect(await rowOf(broken)).toMatchObject({ status: "failed" });
  // The user cannot start it again, because it is not an upload.
  expect(await start(project, broken)).toMatchObject({ status: 409, error: "stock_failed" });
}, 60_000);

it("lets only the owner add, use and remove pictures", async () => {
  const [project, other] = [await readyProject(), await readyProject()];
  const id = await readyAsset(project);
  const stranger = { ...project, user: await newUser() };
  const mixed = { ...other, user: project.user };
  for (const at of [stranger, { ...other, user: stranger.user }, mixed]) {
    expect(await call(at, "", { body: details(png) })).toMatchObject({ status: 404 });
    expect(await start(at, id)).toMatchObject({ status: 404 });
    expect(await remove(at, id)).toMatchObject({ status: 404 });
  }
  for (const rest of ["", `/${id}/process`]) {
    expect(await call(project, rest, { body: details(png), origin: "https://evil.example" })).toMatchObject({ status: 403 });
    expect(await call(project, rest, { body: details(png), cookie: "" })).toMatchObject({ status: 401 });
  }
  expect(await call(project, `/${id}`, { method: "DELETE", origin: "https://evil.example" })).toMatchObject({ status: 403 });
  // The picture of one project cannot be shown in another.
  expect(await edit(other, patchOf(...sceneWith(id)))).toMatchObject({ status: 422, error: "unknown_asset" });
  expect(await assetsOf(other)).toEqual([]);
  expect((await rowOf(id)).hiddenAt).toBeNull();
});

it("refuses other files, sizes and texts, and a ninth picture", async () => {
  const project = await readyProject();
  const good = details(png);
  for (const change of [
    { contentType: "image/svg+xml" }, { contentType: "image/gif" }, { contentLength: 0 }, { contentLength: 10_485_761 },
    { description: " " }, { description: "x".repeat(201) }, { key: "raw/mine.png" }, { requestId: "1" },
  ]) {
    expect(await call(project, "", { body: { ...good, ...change } }), JSON.stringify(change)).toMatchObject({ status: 400 });
  }

  // The same request makes one picture. A changed one is not the same request.
  const answers = await Promise.all([1, 2, 3].map(() => call(project, "", { body: good })));
  expect(new Set(answers.map(({ assetId }) => assetId)).size).toBe(1);
  expect(await call(project, "", { body: { ...good, contentLength: 5 } })).toMatchObject({ status: 409 });
  const signed = new URL(answers[0]!.uploadUrl!).searchParams.get("X-Amz-SignedHeaders");
  expect(signed).toBe("content-length;content-type;host");

  const more = await Promise.all(Array.from({ length: 9 }, () => call(project, "", { body: details(png) })));
  expect(more.filter(({ status }) => status === 200)).toHaveLength(7);
  expect(more.filter(({ error }) => error === "too_many_images")).toHaveLength(2);
  expect(await remove(project, answers[0]!.assetId!)).toMatchObject({ status: 200 });
  expect(await call(project, "", { body: details(png) })).toMatchObject({ status: 200 });
});

it("names what is wrong with a file, and tries again with a new job", async () => {
  const project = await readyProject();
  const outcome = async (file: Buffer, type = "image/png") => {
    const id = await upload(project, file, type);
    await start(project, id);
    await work();
    const { status, errorCode } = await rowOf(id);
    await remove(project, id);
    return [status, errorCode];
  };
  expect(await outcome(Buffer.from("<svg onload='alert(1)'/>"))).toEqual(["failed", "picture_unsupported"]);
  expect(await outcome(jpeg)).toEqual(["failed", "picture_unsupported"]);
  expect(await outcome(claiming(30_000, 30_000))).toEqual(["failed", "picture_too_large"]);
  expect(await outcome(withChunk(png, "acTL", Buffer.alloc(8)))).toEqual(["failed", "picture_animated"]);
  expect(await outcome(Buffer.concat([png.subarray(0, 60), Buffer.alloc(99, 1)]))).toEqual(["failed", "picture_damaged"]);

  // Never uploaded, and uploaded with another size.
  const { assetId = "", uploadUrl = "" } = await call(project, "", { body: details(png) });
  expect(await start(project, assetId)).toMatchObject({ status: 409, error: "upload_missing" });
  await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(3) });
  expect(await start(project, assetId)).toMatchObject({ status: 409, error: "upload_missing" });
  await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(png) });

  onDispatch = () => 503;
  expect(await start(project, assetId)).toMatchObject({ status: 502, error: "worker_rejected" });
  expect(await rowOf(assetId)).toMatchObject({ status: "failed", errorCode: "asset_worker_rejected" });
  onDispatch = () => 202;
  // Two clicks start one job.
  await Promise.all([start(project, assetId), start(project, assetId)]);
  expect(dispatched.filter((job) => job.assetId === assetId)).toHaveLength(2);
  // The file was replaced after it was checked.
  await fetch(uploadUrl, { method: "PUT", headers: { "content-type": "image/png" }, body: new Uint8Array(png) });
  await work();
  expect(await rowOf(assetId)).toMatchObject({ status: "failed", errorCode: "download_source_changed" });
  await start(project, assetId);
  await work();
  const { status, jobId, attempts } = await rowOf(assetId);
  expect([status, attempts]).toEqual(["ready", 3]);
  expect(await tools.runsOfJob(jobId!)).toMatchObject([{ retryCount: 2, status: "success" }]);
});

it("ends an attempt that runs out of time, and ignores what it says later", async () => {
  const project = await readyProject();
  const id = await upload(project, png);
  await start(project, id);
  const late = dispatched.at(-1)!;
  await db.update(projectAssets).set({ deadline: new Date(Date.now() - 1) }).where(eq(projectAssets.id, id));
  const views = await Promise.all([assetsOf(project), assetsOf(project)]);
  for (const view of views) expect(view).toMatchObject([{ status: "failed", errorCode: "asset_deadline", url: null }]);
  await work();
  expect(await rowOf(id)).toMatchObject({ status: "failed", normalizedKey: null });
  await start(project, id);
  await work(late); // Its job has been replaced.
  expect(await rowOf(id)).toMatchObject({ status: "processing" });
  await work();
  expect(await rowOf(id)).toMatchObject({ status: "ready" });

  // A worker cannot name another file, and an unsigned message does nothing.
  const other = await upload(project, png);
  await start(project, other);
  const { jobId, callbackUrl } = dispatched.at(-1)!;
  const event = { type: "succeeded", jobId, latencyMs: 1, bytes: 1, width: 1, height: 1, normalizedKey: `derived/${project.id}/x/picture.png` };
  const say = (key: string) => {
    const body = Buffer.from(JSON.stringify(event));
    return fetch(callbackUrl, { method: "POST", headers: signedHeaders(key, { method: "POST", path: new URL(callbackUrl).pathname, jobId, body }), body });
  };
  expect((await say(env.WORKER_CALLBACK_KEY)).status).toBe(400);
  expect((await say(env.WORKER_DISPATCH_KEY)).status).toBe(401);
  expect(await rowOf(other)).toMatchObject({ status: "processing" });
});

it("refuses an export whose picture is missing, and names the scene", async () => {
  const project = await readyProject();
  const id = await readyAsset(project);
  await edit(project, patchOf(...sceneWith(id)));
  const versionId = await tools.head(project.id);
  await db.update(projectAssets).set({ status: "failed", normalizedKey: null }).where(eq(projectAssets.id, id));
  const { scenes } = (await show(project)).body.current!.edl;
  expect(await tools.start(project, { versionId })).toEqual({ status: 409, error: "asset_missing", sceneId: scenes![0]!.id });
  expect(tools.sent(project)).toEqual([]);

  // A version without it, or whose scene is not shown, does not need it.
  expect(await tools.start(project)).toMatchObject({ status: 202 });
  expect(await edit(project, patchOf({ op: "toggle_words_deleted", wordIds: ["w_0001"], deleted: true }))).toMatchObject({ status: 200 });
  expect(await tools.start(project, { versionId: await tools.head(project.id) })).toMatchObject({ status: 202 });
  expect(tools.sent(project).at(-1)?.assets).toEqual([]);
});

it("stops with the project's files", async () => {
  const project = await readyProject();
  const id = await upload(project, png);
  await db.update(projects).set({ mediaExpiresAt: new Date() }).where(eq(projects.id, project.id));
  expect(await call(project, "", { body: details(png) })).toMatchObject({ status: 410, error: "media_expired" });
  expect(await start(project, id)).toMatchObject({ status: 410, error: "media_expired" });
  expect(dispatched).toEqual([]);
});
