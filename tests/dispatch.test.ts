// Runs the cloud endpoint's checks against messages that the web app really
// signs, and against the local server's answers. Needs Python 3.11 or later.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, it } from "vitest";
import { fakeEnv } from "../apps/web/tests/fixtures.ts";
import { signedHeaders } from "../apps/web/src/lib/webhook.ts";
import { dispatchJob } from "../apps/web/src/lib/worker.ts";
import { workerSecret } from "../scripts/modal-secret.ts";

const env = fakeEnv();
const python = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");

interface Message {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
  /** When it arrives, in seconds. Fixed here, so a slow start of Python changes nothing. */
  now: number;
}
const runner = `
import json, sys
sys.path.insert(0, sys.argv[1])
from dispatch import check
data = json.load(sys.stdin.buffer)
print(json.dumps([check(data["env"], m["method"], m["path"], m["headers"], m["body"].encode(), m["now"]) for m in data["messages"]]))
`;
function check(messages: Message[]) {
  const input = JSON.stringify({ env: { WORKER_DISPATCH_KEY: env.WORKER_DISPATCH_KEY, APP_ORIGIN: env.APP_ORIGIN }, messages });
  const folder = path.resolve(import.meta.dirname, "../workers/media-worker");
  const output = execFileSync(python, ["-I", "-B", "-c", runner, folder], { input, encoding: "utf8", windowsHide: true });
  return JSON.parse(output) as [number, string, string | null, string | null][];
}

const jobId = randomUUID();
const inOneMinute = () => new Date(Date.now() + 60_000).toISOString();
const good = { jobId, kind: "render", deadline: inOneMinute(), callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/render`, text: "नमस्ते" };
function message(job: unknown, { key = env.WORKER_DISPATCH_KEY, id = jobId, at = "/jobs/render", later = 0 } = {}): Message {
  const body = typeof job === "string" ? job : JSON.stringify(job);
  const headers = signedHeaders(key, { method: "POST", path: at, jobId: id, body: Buffer.from(body) });
  return { method: "POST", path: at, headers, body, now: Date.now() / 1000 + later };
}

it("accepts what the web app sends", async () => {
  const sent: Message[] = [];
  for (const kind of ["ingest", "render", "asset", "cutout", "stills", "frames", "reference", "graphic"] as const) {
    await dispatchJob(env, { kind, jobId, deadline: new Date(good.deadline), input: { text: good.text } }, async (url, init) => {
      sent.push({ method: "POST", path: new URL(String(url)).pathname, headers: init!.headers as Record<string, string>, body: Buffer.from(init!.body as Uint8Array).toString(), now: Date.now() / 1000 });
      return new Response(null, { status: 202 });
    });
  }
  expect(check(sent)).toEqual([
    [202, "accepted", "ingest", jobId],
    [202, "accepted", "render", jobId],
    [202, "accepted", "asset", jobId],
    [202, "accepted", "cutout", jobId],
    [202, "accepted", "stills", jobId],
    [202, "accepted", "frames", jobId],
    [202, "accepted", "reference", jobId],
    [202, "accepted", "graphic", jobId],
  ]);
});

it("asks a cloud worker to answer where it can reach this app", async () => {
  const sent: string[] = [];
  const tunnel = { ...env, WORKER_CALLBACK_ORIGIN: "https://tunnel.example" };
  await dispatchJob(tunnel, { kind: "render", jobId, deadline: new Date(good.deadline), input: {} }, async (_url, init) => {
    sent.push(Buffer.from(init!.body as Uint8Array).toString());
    return new Response(null, { status: 202 });
  });
  expect(JSON.parse(sent[0]!)).toMatchObject({ callbackUrl: "https://tunnel.example/api/webhooks/worker/render" });
});

it("gives Modal only what the worker needs", () => {
  const { WORKER_DISPATCH_KEY, WORKER_CALLBACK_KEY, R2_ACCOUNT_ID, R2_BUCKET } = env;
  const all = { ...env, DEEPGRAM_API_KEY: "d".repeat(40), SARVAM_API_KEY: "", WHISPER_MODEL: "D:\\models\\ggml.bin", WHISPER_GPU: "true", WHISPER_LANGUAGE: "hi" } as unknown as Record<string, string>;
  expect(workerSecret(all, "https://app.example")).toEqual({
    WORKER_DISPATCH_KEY, WORKER_CALLBACK_KEY, R2_ACCOUNT_ID, R2_BUCKET,
    DEEPGRAM_API_KEY: "d".repeat(40), WHISPER_LANGUAGE: "hi",
    APP_ORIGIN: "https://app.example",
  });
  expect(() => workerSecret(all, "http://localhost:3000")).toThrow("APP_ORIGIN: must use https");
  expect(() => workerSecret(all, "")).toThrow("APP_ORIGIN: missing");
});

it("refuses everything else", () => {
  const signed = message(good);
  const cases: [Message, number, string][] = [
    [{ ...signed, body: signed.body.replace("render", "ingest") }, 401, "unauthorized"],
    [{ ...signed, path: "/jobs/ingest" }, 401, "unauthorized"],
    [{ ...signed, headers: {} }, 401, "unauthorized"],
    [{ ...signed, headers: { ...signed.headers, "x-worker-signature": "é".repeat(64) } }, 401, "unauthorized"],
    [message(good, { key: env.WORKER_CALLBACK_KEY }), 401, "unauthorized"],
    [message(good, { later: 301 }), 401, "unauthorized"],
    [message(good, { later: -301 }), 401, "unauthorized"],
    [message(good, { id: randomUUID() }), 400, "invalid_job"],
    [message({ ...good, kind: "ingest" }), 400, "invalid_job"],
    [message({ ...good, deadline: "soon" }), 400, "invalid_job"],
    [message({ ...good, deadline: 5 }), 400, "invalid_job"],
    [message("[]"), 400, "invalid_job"],
    [message("not json"), 400, "invalid_job"],
    [message("[".repeat(100_000)), 400, "invalid_job"],
    [message({ ...good, callbackUrl: "https://evil.example/api/webhooks/worker/render" }), 403, "callback_not_allowed"],
    [message({ ...good, callbackUrl: `${env.APP_ORIGIN}/api/webhooks/worker/ingest` }), 403, "callback_not_allowed"],
    [message({ ...good, deadline: new Date(Date.now() - 1_000).toISOString() }), 400, "invalid_deadline"],
    [message({ ...good, deadline: new Date(Date.now() + 3_700_000).toISOString() }), 400, "invalid_deadline"],
    [message({ ...good, text: "x".repeat(2_000_000) }), 413, "body_too_large"],
    [{ ...signed, method: "GET" }, 405, "method_not_allowed"],
    [{ ...signed, path: "/jobs/render/" }, 404, "not_found"],
    [{ ...signed, path: "/jobs/render\n" }, 404, "not_found"],
  ];
  const answers = check(cases.map(([one]) => one));
  expect(answers).toEqual(cases.map(([, status, result]) => [status, result, null, null]));
});
