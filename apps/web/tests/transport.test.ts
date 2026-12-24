// Runs the web app's signing against the real worker server on loopback, and
// the worker's callbacks against the web app's verification.
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { fakeEnv } from "./fixtures.ts";
import { respond } from "../src/lib/http.ts";
import { readWorkerEvent, signedHeaders } from "../src/lib/webhook.ts";
import { dispatchJob } from "../src/lib/worker.ts";
import { parseWorkerEnv } from "../../../workers/media-worker/src/env.ts";
import { SttError } from "../../../workers/media-worker/src/stt/index.ts";
import { createWorkerServer } from "../../../workers/media-worker/src/local-server.ts";
import type { JobHandler } from "../../../workers/media-worker/src/run.ts";
import {
  sendCallback,
  signedHeaders as workerHeaders,
} from "../../../workers/media-worker/src/transport.ts";

const base = fakeEnv();
const workerEnv = parseWorkerEnv({
  NODE_ENV: "test",
  APP_ORIGIN: base.APP_ORIGIN,
  R2_ACCOUNT_ID: base.R2_ACCOUNT_ID,
  R2_BUCKET: base.R2_BUCKET,
  WORKER_DISPATCH_KEY: base.WORKER_DISPATCH_KEY,
  WORKER_CALLBACK_KEY: base.WORKER_CALLBACK_KEY,
});
const callbackPath = "/api/webhooks/worker/ingest";
const otherKey = randomBytes(32).toString("base64url");
const inOneMinute = () => new Date(Date.now() + 60_000);

const cleanups: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function startWorker(handler: JobHandler | null = async () => {}) {
  const ingest = vi.fn(handler ?? (async () => {}));
  const logs: string[] = [];
  const server = createWorkerServer({
    env: workerEnv,
    handlers: handler ? { ingest } : {},
    log: (message) => logs.push(message),
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port, address } = server.address() as AddressInfo;
  expect(address).toBe("127.0.0.1");
  const origin = `http://127.0.0.1:${port}`;
  return { ingest, logs, server, origin, env: { ...base, WORKER_ORIGIN: origin } };
}

/** Sends a job by hand, so each part can be changed after signing. */
async function send(
  origin: string,
  changes: {
    body?: Record<string, unknown>;
    key?: string;
    signedPath?: string;
    path?: string;
    sentBody?: string;
    headers?: Record<string, string>;
  } = {},
) {
  const jobId = randomUUID();
  const path = changes.path ?? "/jobs/ingest";
  const body = JSON.stringify({
    jobId,
    kind: "ingest",
    callbackUrl: `${base.APP_ORIGIN}${callbackPath}`,
    deadline: inOneMinute().toISOString(),
    ...changes.body,
  });
  const headers = signedHeaders(changes.key ?? base.WORKER_DISPATCH_KEY, {
    method: "POST",
    path: changes.signedPath ?? path,
    jobId,
    body: Buffer.from(body),
  });
  const init = {
    method: "POST",
    headers: { ...headers, ...changes.headers },
    body: changes.sentBody ?? body,
  };
  const response = await fetch(origin + path, init);
  const { result } = (await response.json()) as { result: string };
  return { status: response.status, result, init };
}

describe("dispatch", () => {
  it("is accepted with 202 before the work is done", async () => {
    let finish = () => {};
    const worker = await startWorker(
      () => new Promise((resolve) => (finish = resolve)),
    );
    const jobId = randomUUID();
    await dispatchJob(worker.env, {
      kind: "ingest",
      jobId,
      deadline: inOneMinute(),
      input: { projectId: "p1" },
    });
    expect(worker.ingest).toHaveBeenCalledOnce();
    expect(worker.ingest.mock.calls[0]?.[0]).toMatchObject({
      jobId,
      projectId: "p1",
      callbackUrl: "http://localhost:3000/api/webhooks/worker/ingest",
    });
    expect(worker.logs).toEqual([]);
    finish();
    await vi.waitFor(() => expect(worker.logs).toHaveLength(1));
  });

  it("does not let input replace the signed job fields", async () => {
    const worker = await startWorker();
    const jobId = randomUUID();
    await dispatchJob(worker.env, {
      kind: "ingest",
      jobId,
      deadline: inOneMinute(),
      input: { jobId: "x", callbackUrl: "https://evil.example" },
    });
    expect(worker.ingest.mock.calls[0]?.[0].jobId).toBe(jobId);
  });

  it("starts a repeated message only once, even after it finished", async () => {
    const worker = await startWorker();
    const { init } = await send(worker.origin);
    await vi.waitFor(() => expect(worker.logs).toHaveLength(1));
    const replay = await fetch(`${worker.origin}/jobs/ingest`, init);
    expect(replay.status).toBe(202);
    expect(await replay.json()).toEqual({ result: "already_accepted" });
    expect(worker.ingest).toHaveBeenCalledOnce();
  });

  it("reports a worker that is down, or that refuses", async () => {
    const job = {
      kind: "ingest",
      jobId: randomUUID(),
      deadline: inOneMinute(),
      input: {},
    } as const;
    const refusing = await startWorker(null);
    await expect(dispatchJob(refusing.env, job)).rejects.toMatchObject({
      code: "worker_rejected",
    });
    refusing.server.close();
    refusing.server.closeAllConnections();
    await expect(dispatchJob(refusing.env, job)).rejects.toMatchObject({
      code: "worker_unreachable",
    });
  });
});

describe("worker", () => {
  it("rejects anything not signed for this exact message", async () => {
    const { origin, ingest } = await startWorker();
    const forged = [
      { key: otherKey },
      // The callback key must not work in the other direction.
      { key: base.WORKER_CALLBACK_KEY },
      { sentBody: "{}" },
      { signedPath: "/jobs/render" },
      { headers: { "x-worker-job": randomUUID() } },
      // Recent enough, but not the time that was signed.
      { headers: { "x-worker-timestamp": String(Math.floor(Date.now() / 1000) + 60) } },
      { headers: { "x-worker-signature": "" } },
      { headers: { "x-worker-signature": "00" } },
      { headers: { "x-worker-signature": "0".repeat(64) } },
    ];
    for (const changes of forged) {
      expect(await send(origin, changes)).toMatchObject({ status: 401 });
    }
    expect(ingest).not.toHaveBeenCalled();
  });

  it("rejects messages over five minutes old or in the future", async () => {
    const { origin, ingest } = await startWorker();
    const real = Date.now();
    for (const [offset, status] of [
      [-301_000, 401],
      [302_000, 401],
      [-290_000, 202],
    ] as const) {
      vi.useFakeTimers({ now: real + offset, toFake: ["Date"] });
      const signed = signedHeaders(base.WORKER_DISPATCH_KEY, {
        method: "POST",
        path: "/jobs/ingest",
        jobId: "00000000-0000-4000-8000-000000000001",
        body: Buffer.from(jobBody()),
      });
      vi.useRealTimers();
      const response = await fetch(`${origin}/jobs/ingest`, {
        method: "POST",
        headers: signed,
        body: jobBody(),
      });
      expect(response.status).toBe(status);
    }
    expect(ingest).toHaveBeenCalledOnce();

    function jobBody() {
      return JSON.stringify({
        jobId: "00000000-0000-4000-8000-000000000001",
        kind: "ingest",
        callbackUrl: `${base.APP_ORIGIN}${callbackPath}`,
        deadline: new Date(real + 60_000).toISOString(),
      });
    }
  });

  it.each([
    "https://evil.example/api/webhooks/worker/ingest",
    "http://localhost.evil.example:3000/api/webhooks/worker/ingest",
    "http://localhost.evil.example:3000/api/webhooks/worker/ingest",
    "http://localhost:3001/api/webhooks/worker/ingest",
    "http://localhost:3000/api/webhooks/worker/render",
    "http://localhost:3000/api/webhooks/worker/ingest?next=x",
  ])("refuses the callback %s", async (callbackUrl) => {
    const { origin, ingest } = await startWorker();
    expect(await send(origin, { body: { callbackUrl } })).toMatchObject({
      status: 403,
      result: "callback_not_allowed",
    });
    expect(ingest).not.toHaveBeenCalled();
  });

  it("refuses bad jobs, deadlines, sizes and paths", async () => {
    const { origin, ingest } = await startWorker();
    const status = async (changes: Parameters<typeof send>[1]) =>
      (await send(origin, changes)).status;
    expect(await status({ body: { jobId: randomUUID() } })).toBe(400);
    expect(await status({ body: { kind: "render" } })).toBe(400);
    for (const offset of [-1_000, 3_700_000]) {
      const deadline = new Date(Date.now() + offset).toISOString();
      expect(await status({ body: { deadline } })).toBe(400);
    }
    expect(await status({ path: "/jobs/other" })).toBe(404);
    expect(await status({ body: { pad: "x".repeat(2_000_001) } })).toBe(413);
    expect((await fetch(`${origin}/jobs/ingest`)).status).toBe(405);
    expect((await fetch(`${origin}/health`)).status).toBe(200);
    expect(ingest).not.toHaveBeenCalled();
  });

  it("aborts a job at its deadline and never logs error details", async () => {
    const worker = await startWorker(
      (_job, { signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () =>
            reject(new Error("https://signed.example/secret")),
          );
        }),
    );
    const deadline = new Date(Date.now() + 300).toISOString();
    expect((await send(worker.origin, { body: { deadline } })).status).toBe(202);
    await vi.waitFor(() => expect(worker.logs).toHaveLength(1));
    expect(worker.logs[0]).toMatch(/ failed: ingest_deadline$/);
    expect(worker.logs[0]).not.toContain("secret");
  });

  it.each([
    [new SttError("invalid_response"), "stt_invalid_response"],
    [new Error("https://signed.example/secret"), "ingest_unexpected"],
  ])("logs the stored code of a failure, and nothing else", async (error, code) => {
    const worker = await startWorker(() => Promise.reject(error));
    expect((await send(worker.origin)).status).toBe(202);
    await vi.waitFor(() => expect(worker.logs).toHaveLength(1));
    expect(worker.logs[0]).toMatch(new RegExp(`^ingest [0-9a-f-]{36} failed: ${code}$`));
  });
});

describe("callback", () => {
  const EventSchema = z.strictObject({ jobId: z.uuid(), status: z.string() });
  const touchDatabase = vi.fn();
  /** What a webhook route does. The spy stands for its first query. */
  const webhook = (request: Request) =>
    respond(async () => {
      const event = await readWorkerEvent(request, base, EventSchema);
      touchDatabase(event);
      return new Response(null, { status: 204 });
    });
  afterEach(() => touchDatabase.mockClear());

  const jobId = randomUUID();
  const url = `${base.APP_ORIGIN}${callbackPath}`;
  const event = { jobId, status: "completed" };
  function signed(
    value: unknown = event,
    key = base.WORKER_CALLBACK_KEY,
    changes: { path?: string; body?: string; headers?: object } = {},
  ) {
    const body = JSON.stringify(value);
    const headers = workerHeaders(key, {
      method: "POST",
      path: changes.path ?? callbackPath,
      jobId,
      body: Buffer.from(body),
    });
    return new Request(url, {
      method: "POST",
      headers: { ...headers, ...changes.headers },
      body: changes.body ?? body,
    });
  }

  it("delivers an authentic event to the web app", async () => {
    const send = vi.fn((input: unknown, init?: RequestInit) =>
      webhook(new Request(String(input), init)),
    );
    await sendCallback(
      workerEnv,
      { jobId, callbackUrl: url },
      { status: "completed" },
      { fetch: send as typeof fetch },
    );
    expect(send).toHaveBeenCalledOnce();
    expect(touchDatabase).toHaveBeenCalledWith(event);
  });

  it("rejects stale or modified events before any database access", async () => {
    vi.useFakeTimers({ now: Date.now() - 301_000, toFake: ["Date"] });
    const stale = signed();
    vi.useRealTimers();
    const requests = [
      stale,
      signed(event, otherKey),
      signed(event, base.WORKER_DISPATCH_KEY),
      signed(event, undefined, { path: "/api/webhooks/worker/render" }),
      signed(event, undefined, {
        body: JSON.stringify({ ...event, status: "failed" }),
      }),
      signed(event, undefined, { headers: { "x-worker-job": randomUUID() } }),
      signed(event, undefined, { headers: { "x-worker-signature": "abc" } }),
      new Request(url, { method: "POST", body: JSON.stringify(event) }),
    ];
    for (const request of requests) {
      expect((await webhook(request)).status).toBe(401);
    }
    expect(touchDatabase).not.toHaveBeenCalled();
  });

  it("rejects authentic events that are malformed or for another job", async () => {
    for (const value of [{ ...event, extra: 1 }, { ...event, jobId: randomUUID() }, []]) {
      expect((await webhook(signed(value))).status).toBe(400);
    }
    const huge = signed({ ...event, status: "x".repeat(5_000_001) });
    expect((await webhook(huge)).status).toBe(413);
    expect(touchDatabase).not.toHaveBeenCalled();
  });

  it("retries server and network errors, but not a refusal", async () => {
    const job = { jobId, callbackUrl: url };
    const attempts = async (statuses: number[]) => {
      const send = vi.fn(async () => {
        const status = statuses.shift() ?? 500;
        if (status === 0) throw new TypeError("network");
        return new Response(null, { status });
      });
      const options = { fetch: send as typeof fetch, delays: [1, 1] };
      const ok = await sendCallback(workerEnv, job, {}, options).then(
        () => true,
        () => false,
      );
      return [ok, send.mock.calls.length];
    };
    expect(await attempts([0, 503, 204])).toEqual([true, 3]);
    expect(await attempts([500, 500, 500])).toEqual([false, 3]);
    expect(await attempts([401])).toEqual([false, 1]);
    // A redirect could lead to a server that is not approved.
    expect(await attempts([302])).toEqual([false, 1]);
  });
});
