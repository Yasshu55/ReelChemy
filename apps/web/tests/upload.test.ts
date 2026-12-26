import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listProjects } from "../src/db/projects.ts";
import { projects, rateLimits, users } from "../src/db/schema.ts";
import { signAccessToken } from "../src/lib/auth.ts";
import { respond } from "../src/lib/http.ts";
import { MAX_UPLOAD_BYTES } from "../src/lib/r2.ts";
import { listSpeech } from "../src/lib/speech.ts";
import { createUpload, type PutOptions } from "../src/lib/upload-client.ts";
import {
  MAX_FILE_BYTES,
  type UploadTicket,
  videoExtension,
} from "../src/lib/upload-rules.ts";
import { presignVideoUpload } from "../src/lib/uploads.ts";
import { fakeEnv } from "./fixtures.ts";
import { createTestDb } from "./pglite.ts";

const env = fakeEnv();
const { client, db } = await createTestDb();
const [alice, bob] = [randomUUID(), randomUUID()];
const cookies = new Map<string, string>();
for (const id of [alice, bob]) {
  await db.insert(users).values({ id, email: `${id}@upload.test` });
  cookies.set(id, `rc_access=${await signAccessToken(env, id)}`);
}
afterAll(() => client.close());
beforeEach(async () => {
  await db.delete(projects);
  await db.delete(rateLimits);
});

async function presign(
  body: unknown,
  {
    user = alice,
    origin = env.APP_ORIGIN,
  }: { user?: string; origin?: string | null } = {},
) {
  const headers = new Headers({ cookie: cookies.get(user) ?? "" });
  if (origin !== null) headers.set("origin", origin);
  const request = new Request(`${env.APP_ORIGIN}/api/uploads/presign`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const response = await respond(() =>
    presignVideoUpload(request, { env, db }),
  );
  return {
    status: response.status,
    body: (await response.json()) as UploadTicket & { error?: string },
    headers: response.headers,
  };
}
const file = { filename: "My clip.mp4", contentLength: 1_234 };

describe("presign", () => {
  it("has the speech written down by whom the settings name", async () => {
    await presign(file);
    env.STT_PROVIDER = "whisper";
    await presign(file).finally(() => delete env.STT_PROVIDER);
    const found = await db.select({ provider: projects.sttProvider }).from(projects);
    expect(found.map(({ provider }) => provider).sort()).toEqual(["deepgram", "whisper"]);
  });

  it("lets the user choose who writes the speech down, among those that are set up", async () => {
    expect(listSpeech(env).map(({ id }) => id)).toEqual(["deepgram"]);
    expect(await presign({ ...file, sttProvider: "whisper" })).toMatchObject({ status: 400, body: { error: "speech_not_configured" } });
    expect((await presign({ ...file, sttProvider: "other" })).status).toBe(400);
    expect(await db.select().from(projects)).toEqual([]);

    env.STT_PROVIDERS = ["deepgram", "whisper"];
    try {
      expect(listSpeech(env)).toEqual([
        { id: "deepgram", name: "Deepgram" }, { id: "whisper", name: "Whisper" },
      ]);
      const { body } = await presign({ ...file, sttProvider: "whisper" });
      expect((await db.select().from(projects))[0]).toMatchObject({ id: body.projectId, sttProvider: "whisper" });
      expect((await presign({ ...file, sttProvider: "sarvam" })).status).toBe(400);
    } finally {
      delete env.STT_PROVIDERS;
    }
  });

  it("creates an owned project with a UUID key and an exact signature", async () => {
    const { status, body, headers } = await presign(file);
    expect(status).toBe(200);
    expect(headers.get("cache-control")).toBe("no-store");
    const [project] = await db.select().from(projects);
    expect(project).toMatchObject({
      id: body.projectId,
      userId: alice,
      title: "My clip",
      status: "uploading",
      expectedBytes: 1_234,
      rawVideoKey: `raw/${alice}/${body.projectId}.mp4`,
    });
    expect(body.projectId).toMatch(/^[0-9a-f-]{36}$/);
    const url = new URL(body.uploadUrl);
    expect(url.pathname).toBe(`/${env.R2_BUCKET}/${project?.rawVideoKey}`);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
      "content-length;content-type;host",
    );
    expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
    // Signed URLs are never stored.
    expect(JSON.stringify(project)).not.toContain("X-Amz");
  });

  it("accepts exactly 1 to 524288000 bytes", async () => {
    expect(MAX_FILE_BYTES).toBe(524_288_000);
    expect(MAX_FILE_BYTES).toBe(MAX_UPLOAD_BYTES);
    for (const contentLength of [1, MAX_FILE_BYTES]) {
      expect((await presign({ ...file, contentLength })).status).toBe(200);
    }
    for (const contentLength of [0, -1, 1.5, "5", null, MAX_FILE_BYTES + 1]) {
      expect((await presign({ ...file, contentLength })).status).toBe(400);
    }
    expect(await db.select().from(projects)).toHaveLength(2);
  });

  it("derives the type from the extension", async () => {
    const types = { "a.MP4": "video/mp4", "b.mov": "video/quicktime", "c.x.webm": "video/webm" };
    for (const [filename, type] of Object.entries(types)) {
      expect((await presign({ ...file, filename })).body.contentType).toBe(type);
    }
  });

  it.each(["clip", "clip.exe", "clip.mp4.exe", ".mp4", "clip.", "mp4", "a.constructor"])(
    "rejects the file name %s",
    async (filename) => {
      expect(videoExtension(filename)).toBeNull();
      const { status, body } = await presign({ ...file, filename });
      expect([status, body.error]).toEqual([400, "unsupported_type"]);
      expect(await db.select().from(projects)).toEqual([]);
    },
  );

  it("never lets a file name shape the key", async () => {
    const filename = "../../derived/evil\u0000\u202e.mp4";
    const { body } = await presign({ ...file, filename });
    const [project] = await db.select().from(projects);
    expect(project?.rawVideoKey).toBe(`raw/${alice}/${body.projectId}.mp4`);
    expect(project?.title).toBe("../../derived/evil");
  });

  it("rejects malformed, oversized and extended bodies", async () => {
    expect((await presign("{")).status).toBe(400);
    expect((await presign({ ...file, userId: bob })).status).toBe(400);
    expect((await presign("x".repeat(10_001))).status).toBe(413);
  });

  it("requires the app origin and a session", async () => {
    for (const origin of [null, "null", "https://evil.example"]) {
      expect((await presign(file, { origin })).status).toBe(403);
    }
    expect((await presign(file, { user: "nobody" })).status).toBe(401);
    expect(await db.select().from(projects)).toEqual([]);
  });

  it("limits uploads per user", async () => {
    await db.insert(rateLimits).values(
      // Covers this window and the next, in case the clock crosses over.
      [0, 600].map((offset) => ({
        bucket: `upload:${alice}`,
        windowStart: new Date(
          (Math.floor(Date.now() / 600_000) * 600 + offset) * 1000,
        ),
        count: 30,
      })),
    );
    expect((await presign(file)).status).toBe(429);
    expect((await presign(file, { user: bob })).status).toBe(200);
  });
});

describe("retry", () => {
  it("signs a new URL for the same project after the first expires", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    try {
      const first = await presign(file);
      vi.setSystemTime(Date.now() + 601_000);
      const again = await presign({ ...file, projectId: first.body.projectId });
      expect(again.status).toBe(200);
      const [before, after] = [first, again].map(
        ({ body }) => new URL(body.uploadUrl),
      );
      expect(after?.pathname).toBe(before?.pathname);
      expect(after?.searchParams.get("X-Amz-Date")).not.toBe(
        before?.searchParams.get("X-Amz-Date"),
      );
      expect(await db.select().from(projects)).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses another owner, another file and a project past uploading", async () => {
    const { projectId } = (await presign(file)).body;
    const refused = async (body: object, user: string = alice) => {
      const result = await presign({ ...file, projectId, ...body }, { user });
      expect([result.status, result.body.error]).toEqual([
        404,
        "upload_not_found",
      ]);
    };
    await refused({}, bob);
    await refused({ projectId: randomUUID() });
    await refused({ contentLength: 1_235 });
    await refused({ filename: "My clip.mov" });
    await db
      .update(projects)
      .set({ status: "ingesting" })
      .where(eq(projects.id, projectId));
    await refused({});
  });
});

it("lists only the owner's projects, newest first", async () => {
  await presign(file);
  await presign({ ...file, filename: "Bob.mp4" }, { user: bob });
  await presign({ ...file, filename: "Second.mp4" });
  const titles = async (user: string) =>
    (await listProjects(db, user)).map((project) => project.title);
  expect(await titles(alice)).toEqual(["Second", "My clip"]);
  expect(await titles(bob)).toEqual(["Bob"]);
});

describe("browser upload", () => {
  const clip = (name = "clip.mp4", size = 4) =>
    new File([new Uint8Array(size)], name);
  const live = () => new AbortController().signal;

  /** The real API behind a browser whose R2 answers come from a list. */
  function browser(
    answers: (number | "offline")[],
    video = clip(),
    duringPut: () => void = () => undefined,
  ) {
    const requests: { projectId?: string }[] = [];
    const puts: PutOptions[] = [];
    const run = createUpload(video, {
      readDuration: async () => 30,
      apiFetch: async (_input, init) => {
        requests.push(JSON.parse(String(init.body)));
        const { status, body } = await presign(String(init.body));
        return Response.json(body, { status });
      },
      put: async (options) => {
        puts.push(options);
        duringPut();
        const answer = answers.shift();
        if (answer === undefined || answer === "offline") {
          throw new Error("offline");
        }
        options.onProgress(1);
        return answer;
      },
    });
    return { run, requests, puts };
  }

  it("sends the file with the signed type and reports progress", async () => {
    const { run, puts } = browser([200], clip("clip.mov"));
    const progress = vi.fn();
    expect(await run(live(), progress)).toEqual({ ok: true, projectId: expect.any(String) });
    expect(puts[0]).toMatchObject({ contentType: "video/quicktime" });
    expect(progress).toHaveBeenCalledWith(1);
  });

  it("recovers from a dropped connection and an expired URL", async () => {
    const { run, requests, puts } = browser(["offline", 403, 200]);
    const failed = { ok: false, error: "failed" };
    expect(await run(live(), vi.fn())).toEqual(failed);
    expect(await run(live(), vi.fn())).toEqual(failed);
    expect(await run(live(), vi.fn())).toEqual({ ok: true, projectId: expect.any(String) });
    const [project, ...others] = await db.select().from(projects);
    expect(others).toEqual([]);
    expect(requests.map((request) => request.projectId)).toEqual([
      undefined,
      project?.id,
      project?.id,
    ]);
    expect(puts).toHaveLength(3);
  });

  it("starts a new project if the first one is gone", async () => {
    const { run } = browser(["offline", 200]);
    await run(live(), vi.fn());
    await db.delete(projects);
    expect(await run(live(), vi.fn())).toEqual({ ok: true, projectId: expect.any(String) });
    expect(await db.select().from(projects)).toHaveLength(1);
  });

  it("reports a cancelled upload, which can be tried again", async () => {
    const controller = new AbortController();
    const { run, puts } = browser(["offline", 200], clip(), () =>
      controller.abort(),
    );
    const cancelled = { ok: false, error: "cancelled" };
    expect(await run(controller.signal, vi.fn())).toEqual(cancelled);
    expect(puts).toHaveLength(1);
    expect((await run(live(), vi.fn())).ok).toBe(true);
  });

  it("stops bad files before contacting the server", async () => {
    const huge = clip();
    Object.defineProperty(huge, "size", { value: MAX_FILE_BYTES + 1 });
    const cases: [File, number | null, string][] = [
      [clip("clip.avi"), 30, "unsupported_type"],
      [clip("clip.mp4", 0), 30, "empty"],
      [huge, 30, "too_large"],
      [clip(), 300.1, "too_long"],
    ];
    const apiFetch = vi.fn(async () => new Response(null, { status: 401 }));
    for (const [video, duration, error] of cases) {
      const run = createUpload(video, {
        apiFetch,
        put: async () => 200,
        readDuration: async () => duration,
      });
      expect(await run(live(), vi.fn())).toEqual({ ok: false, error });
    }
    expect(apiFetch).not.toHaveBeenCalled();
    // Exactly five minutes and an unreadable duration both go to the server.
    for (const duration of [300, null]) {
      const run = createUpload(clip(), {
        apiFetch,
        put: async () => 200,
        readDuration: async () => duration,
      });
      expect(await run(live(), vi.fn())).toEqual({
        ok: false,
        error: "signed_out",
      });
    }
  });
});
