// Builds the app for Cloudflare and runs the exact deployment files in workerd,
// in production mode. The database, storage, worker and Langfuse are stand-ins.
// Needs Linux or WSL. See docs/local.md.
//
// With LIVE_LLM=1, OPENAI_API_KEY and LLM_MODEL it also sends one real AI edit,
// which uses paid credit.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkBundle, secretsOf } from "../scripts/check-bundle.ts";
import { eq } from "../apps/web/tests/drizzle.ts";
import { fakeAuthSettings } from "../apps/web/tests/fixtures.ts";
import { type DispatchedJob, success } from "../apps/web/tests/ingest.ts";
import { createDb, type Db } from "../apps/web/src/db/client.ts";
import { pipelineRuns, users } from "../apps/web/src/db/schema.ts";
import type { EditState } from "../apps/web/src/db/versions.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import type { ProjectView } from "../apps/web/src/lib/project-view.ts";
import { createSession } from "../apps/web/src/lib/refresh.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";

// Loading offline-fetch below replaces it.
const realFetch = globalThis.fetch;
const { STAND_IN } = await import("./fixtures/offline-fetch.ts");

const root = path.resolve(import.meta.dirname, "..");
const web = path.join(root, "apps/web");
const ORIGIN = "https://app.offline.example";
const WORKER = "https://worker.offline.example";
const live = process.env.LIVE_LLM === "1";
if (live && !(process.env.OPENAI_API_KEY && process.env.LLM_MODEL)) throw new Error("LIVE_LLM=1 needs OPENAI_API_KEY and LLM_MODEL");
const MODEL = (live && process.env.LLM_MODEL) || "offline-model";

const settings = {
  ...fakeAuthSettings(),
  APP_ORIGIN: ORIGIN,
  JWT_ISSUER: ORIGIN,
  WORKER_ORIGIN: WORKER,
  DATABASE_URL: "postgresql://app:database-password@db.offline.example/app",
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "b".repeat(32),
  R2_SECRET_ACCESS_KEY: "c".repeat(64),
  R2_BUCKET: "reelchemy-offline",
  LLM_PROVIDER: "openai",
  LLM_MODEL: MODEL,
  OPENAI_API_KEY: (live && process.env.OPENAI_API_KEY) || "offline-openai-key",
  LANGFUSE_BASE_URL: "https://langfuse.offline.example",
  LANGFUSE_PROJECT_ID: "offline-project",
  LANGFUSE_SECRET_KEY: "offline-langfuse-key",
};
const env = parseWebEnv({ ...settings, NODE_ENV: "production" });

/** The parts of Miniflare used here. It comes with wrangler. */
interface Miniflare {
  ready: Promise<URL>;
  dispatchFetch(url: string, init?: RequestInit): Promise<Response>;
  dispose(): Promise<void>;
}
const fromWrangler = createRequire(createRequire(path.join(web, "package.json")).resolve("wrangler/package.json"));
const { convertV4MiniflareOptions, Miniflare, Response: WorkerResponse } = fromWrangler("miniflare") as {
  Miniflare: new (options: object) => Miniflare;
  Response: typeof Response;
  /** Version 5 wants a much longer form. This is its own short one. */
  convertV4MiniflareOptions: (options: object) => object;
};

const out = mkdtempSync(path.join(os.tmpdir(), "reelchemy-runtime-"));
let standIn: ChildProcess;
let workerd: Miniflare;
let db: Db;
let bundle: ReturnType<typeof checkBundle>;
/** The next AI edit goes to the real vendor. */
let askVendor = false;
let vendorCalls = 0;
const jobs: DispatchedJob[] = [];
const refused: string[] = [];

/** Everything the worker requests from outside arrives here. */
async function outside(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const body = ["GET", "HEAD"].includes(request.method) ? null : await request.arrayBuffer();
  if (url.origin === WORKER) {
    jobs.push(JSON.parse(Buffer.from(body!).toString()) as DispatchedJob);
    return new WorkerResponse(null, { status: 202 });
  }
  const headers = Object.fromEntries([...request.headers].filter(([name]) => name !== "host" && name !== "content-length"));
  let target: string;
  if (askVendor && url.href === "https://api.openai.com/v1/chat/completions") {
    vendorCalls += 1;
    target = url.href;
  } else if (/(^|\.)(offline\.example|r2\.cloudflarestorage\.com)$|^api\.openai\.com$/.test(url.hostname)) {
    target = `${STAND_IN}/${url.hostname}${url.pathname}${url.search}`;
  } else {
    refused.push(url.hostname);
    return new WorkerResponse(null, { status: 502 });
  }
  const answer = await realFetch(target, { method: request.method, headers, body, redirect: "manual" });
  const kept = Object.fromEntries(
    [...answer.headers].filter(([name]) => !/^(content-encoding|transfer-encoding|connection|keep-alive)$/.test(name)),
  );
  return new WorkerResponse(
    request.method === "HEAD" || [204, 304].includes(answer.status) ? null : await answer.arrayBuffer(),
    { status: answer.status, headers: kept },
  );
}

const control = async (value?: object) =>
  (await (
    await realFetch(`${STAND_IN}/control`, value ? { method: "PUT", body: JSON.stringify(value) } : {})
  ).json()) as { asked: unknown[]; traces: { body: unknown }[] };

beforeAll(async () => {
  if (process.platform !== "linux") throw new Error("OpenNext needs Linux or WSL, see docs/local.md");
  // As on a developer's computer, the settings are there while building.
  execFileSync("pnpm", ["exec", "opennextjs-cloudflare", "build"], {
    cwd: web,
    stdio: ["ignore", "ignore", "inherit"],
    env: { ...process.env, ...settings, NODE_ENV: "production", NEXT_TELEMETRY_DISABLED: "1" },
  });
  bundle = checkBundle(out, secretsOf(settings));

  standIn = spawn(process.execPath, ["tests/fixtures/stand-in.ts"], { cwd: root, stdio: "inherit" });
  await vi.waitFor(() => realFetch(`${STAND_IN}/health`), { timeout: 30_000 });
  db = createDb(env.DATABASE_URL);

  const config = JSON.parse(readFileSync(path.join(web, "wrangler.jsonc"), "utf8")) as {
    compatibility_date: string;
    compatibility_flags: string[];
  };
  const options = convertV4MiniflareOptions({
    modules: true,
    modulesRoot: out,
    scriptPath: bundle.worker,
    compatibilityDate: config.compatibility_date,
    compatibilityFlags: config.compatibility_flags,
    bindings: settings,
    assets: { directory: path.join(web, ".open-next/assets"), binding: "ASSETS", routerConfig: { has_user_worker: true } },
    outboundService: outside,
    cf: false,
  });
  workerd = new Miniflare(options);
  await workerd.ready;
}, 300_000);

afterAll(async () => {
  standIn?.kill();
  // It can wait forever if workerd did not start.
  await Promise.race([workerd?.dispose(), new Promise((resolve) => setTimeout(resolve, 10_000))]);
  rmSync(out, { recursive: true, force: true });
});

async function signIn() {
  const id = randomUUID();
  await db.insert(users).values({ id, email: `${id}@runtime.test` });
  const cookie = (await createSession({ env, db }, id)).map((c) => c.split(";")[0]).join("; ");
  const call = async <T>(url: string, body?: object) => {
    const response = await workerd.dispatchFetch(`${ORIGIN}${url}`, {
      method: body ? "POST" : "GET",
      headers: { cookie, ...(body ? { origin: ORIGIN, "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
    });
    const text = await response.text();
    const json = response.headers.get("content-type")?.includes("json");
    return { status: response.status, text, body: (json ? JSON.parse(text) : null) as T };
  };
  return { id, call };
}
type User = Awaited<ReturnType<typeof signIn>>;

const speech = "Most people quit too early. The first ten videos teach you more than any course. So record one today and post it.";

/** Uploads, starts the job and answers as the media worker would. */
async function makeProject({ call }: User) {
  const bytes = Buffer.alloc(2_000, 7);
  const ticket = await call<{ projectId: string; uploadUrl: string; contentType: string }>(
    "/api/uploads/presign",
    { filename: "clip.mp4", contentLength: bytes.length },
  );
  expect(ticket.status).toBe(200);
  const { projectId: id, uploadUrl, contentType } = ticket.body;
  const upload = await fetch(uploadUrl, { method: "PUT", headers: { "content-type": contentType }, body: bytes });
  expect(upload.status).toBe(200);

  expect(await call(`/api/projects/${id}/ingest`, {})).toMatchObject({ status: 202 });
  const job = jobs.find(({ projectId }) => projectId === id)!;
  const words = speech.split(" ").map((text, i) => ({
    id: `w_${String(i + 1).padStart(4, "0")}`,
    text,
    startMs: i * 400,
    endMs: i * 400 + 350,
    confidence: 0.9,
    isFiller: false,
    timing: "measured" as const,
  }));
  const durationMs = words.length * 400;
  const event = success(job, {
    durationMs,
    analysis: { sourceDurationMs: durationMs, silences: [] },
    transcript: { ...success(job).transcript, words },
  });
  const url = "/api/webhooks/worker/ingest";
  const body = Buffer.from(JSON.stringify(event));
  const report = (key: string) =>
    workerd.dispatchFetch(`${ORIGIN}${url}`, {
      method: "POST",
      headers: signedHeaders(key, { method: "POST", path: url, jobId: job.jobId, body }),
      body,
    });
  expect((await report(env.WORKER_DISPATCH_KEY)).status).toBe(401);
  expect((await report(env.WORKER_CALLBACK_KEY)).status).toBe(200);
  const project = await call<ProjectView>(`/api/projects/${id}`);
  expect(project.body).toMatchObject({ status: "ready", current: { versionNumber: 1 } });
  return { id, current: project.body.current! };
}
const promptBody = (expectedVersionId: string, prompt: string) => ({
  requestId: randomUUID(),
  expectedVersionId,
  prompt,
});

it("contains no media, command line, test code or secrets, and fits Workers Free", () => {
  expect(bundle.problems).toEqual([]);
  console.log(`server code: ${Math.ceil(bundle.gzipBytes / 1024)} KiB compressed`);
});

describe("in workerd", { timeout: 60_000 }, () => {
  it("shows pages and files, and nothing to a stranger", async () => {
    const get = (url: string) => workerd.dispatchFetch(`${ORIGIN}${url}`, { redirect: "manual" });
    const login = await get("/login");
    expect(login.status).toBe(200);
    const html = await login.text();
    const script = /\/_next\/static\/[^"]+\.js/.exec(html)?.[0];
    expect((await get(script!)).status).toBe(200);
    expect((await get("/.well-known/jwks.json")).status).toBe(200);
    expect((await get(`/api/projects/${randomUUID()}`)).status).toBe(401);
    const dashboard = await get("/dashboard");
    expect(dashboard.status).toBe(307);
    expect(dashboard.headers.get("location")).toContain("/login?resume");
    const google = await get("/api/auth/google");
    expect(google.headers.get("location")).toContain("https://accounts.google.com/");
    expect(google.headers.get("set-cookie")).toContain("Secure");
  });

  it("renews and ends a session", async () => {
    const { call } = await signIn();
    expect((await call("/api/auth/refresh", {})).status).toBe(204);
    expect((await call("/api/auth/logout", {})).status).toBe(204);
  });

  it("takes a video from upload to an AI edit, and back", async () => {
    const user = await signIn();
    const { id, current } = await makeProject(user);
    for (const page of ["/dashboard", `/editor/${id}`]) {
      expect((await user.call(page)).status).toBe(200);
    }
    const patch = {
      summary: "Bigger",
      operations: [{ op: "update_caption_style", patch: { fontSize: 90 } }],
    };
    await control({ replies: ["not JSON", JSON.stringify(patch)] });
    const edited = await user.call<EditState & { summary: string }>(
      `/api/projects/${id}/edl/prompt`,
      promptBody(current.versionId, "Bigger captions"),
    );
    expect(edited.body).toMatchObject({
      summary: "Bigger",
      current: { versionNumber: 2, edl: { captionStyle: { fontSize: 90 } } },
    });
    // The trace goes out after the response, which workerd must allow.
    await expect.poll(async () => (await control()).traces.length).toBe(1);
    const { asked, traces } = await control();
    expect(asked).toMatchObject([{ reasoning_effort: null, max_tokens: 4_096 }, { reasoning_effort: null }]);
    expect(JSON.stringify(traces[0]!.body)).toContain('"langfuse.observation.metadata.repairs","value":{"doubleValue":1}');

    const manual = await user.call<EditState>(`/api/projects/${id}/edl/manual`, {
      requestId: randomUUID(),
      expectedVersionId: edited.body.current.versionId,
      patch: { summary: "Fix", operations: [{ op: "update_word_text", wordId: "w_0001", text: "नमस्ते" }] },
    });
    expect(manual.body.current.edl.words[0]?.text).toBe("नमस्ते");
    const undone = await user.call<EditState>(`/api/projects/${id}/edl/undo`, {
      requestId: randomUUID(),
      expectedVersionId: manual.body.current.versionId,
    });
    expect(undone.body.current.versionId).toBe(edited.body.current.versionId);
    expect((await (await signIn()).call(`/api/projects/${id}`)).status).toBe(404);
  });

  it("measures processor time", async () => {
    const user = await signIn();
    const { id, current } = await makeProject(user);
    let head = current.versionId;
    let fontSize = 40;
    const save = async () => {
      fontSize = fontSize === 90 ? 40 : fontSize + 1;
      const answer = await user.call<EditState>(`/api/projects/${id}/edl/manual`, {
        requestId: randomUUID(),
        expectedVersionId: head,
        patch: { summary: "Size", operations: [{ op: "update_caption_style", patch: { fontSize } }] },
      });
      head = answer.body.current.versionId;
      return answer;
    };
    const routes: [string, () => Promise<{ status: number }>, number][] = [
      ["a static file", () => user.call("/fonts/Anton.ttf"), 100],
      ["GET jwks.json, no database", () => user.call("/.well-known/jwks.json"), 100],
      ["GET /login, signed out", () => workerd.dispatchFetch(`${ORIGIN}/login`).then(async (r) => (await r.text(), r)), 100],
      ["GET /dashboard", () => user.call("/dashboard"), 100],
      ["GET /editor/[id]", () => user.call(`/editor/${id}`), 100],
      ["GET /api/projects/[id]", () => user.call(`/api/projects/${id}`), 100],
      ["POST .../edl/manual", save, 100],
    ];
    const rows = [];
    for (const [name, call, times] of routes) {
      for (let i = 0; i < 20; i += 1) expect((await call()).status).toBe(200);
      const before = workerdCpuMs();
      const start = performance.now();
      for (let i = 0; i < times; i += 1) await call();
      rows.push({
        route: name,
        cpuMs: Number(((workerdCpuMs() - before) / times).toFixed(1)),
        wallMs: Number(((performance.now() - start) / times).toFixed(1)),
      });
    }
    console.table(rows);
    expect(rows.every(({ cpuMs }) => cpuMs > 0)).toBe(true);
  });

  it.runIf(live)("gets one real edit from the model of the settings", { timeout: 130_000 }, async () => {
    const user = await signIn();
    const { id, current } = await makeProject(user);
    askVendor = true;
    const prompt = "Make the captions yellow and add a short title at the start.";
    const edited = await user
      .call<EditState & { summary: string; error?: string }>(
        `/api/projects/${id}/edl/prompt`,
        promptBody(current.versionId, prompt),
      )
      .finally(() => (askVendor = false));
    const [run] = await db.select().from(pipelineRuns).where(eq(pipelineRuns.stage, "ai_patch")).then((runs) => runs.filter((r) => r.projectId === id));
    const { summary, error, current: next } = edited.body;
    console.log(JSON.stringify({ status: edited.status, error, summary, style: next?.edl.captionStyle, titles: next?.edl.overlays, run, vendorCalls }, null, 1));
    expect(edited.status).toBe(200);
    expect(next.versionNumber).toBe(2);
    expect(next.edl.overlays).toHaveLength(1);
    expect(run).toMatchObject({ provider: "openai", model: MODEL, status: "success" });
    expect(run!.inputTokens).toBeGreaterThan(1_000);
    expect(vendorCalls).toBe(1 + run!.retryCount);
  });

  it("asked no other service for anything", () => {
    expect(refused).toEqual([]);
  });
});

/** Processor time of the workerd processes this test started, from Linux. */
function workerdCpuMs(): number {
  let ticks = 0;
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (!stat.includes("(workerd)") || Number(fields[1]) !== process.pid) continue;
      ticks += Number(fields[11]) + Number(fields[12]);
    } catch {
      // It ended while being read.
    }
  }
  return ticks * 10;
}
