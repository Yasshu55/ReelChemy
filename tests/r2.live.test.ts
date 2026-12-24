// Proves the real test bucket enforces what SPEC.md §6.2 relies on. Writes a
// few tiny objects under unique keys and deletes them. Run it by name:
//   pnpm exec vitest run tests/r2.live.test.ts
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import { presign, presignUpload } from "../apps/web/src/lib/r2.ts";

const envFile = path.resolve(import.meta.dirname, "../.env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = parseWebEnv({ ...process.env, NODE_ENV: "test" });

const origin = env.APP_ORIGIN;
const foreignOrigin = "https://denied.example";
const contentType = "video/mp4";
const body = new TextEncoder().encode("reelchemy live check");
const run = randomUUID();
const keys = {
  raw: `raw/live-test/${run}.mp4`,
  derived: `derived/live-test/${run}.mp4`,
  rejected: `raw/live-test/${run}-rejected.mp4`,
  png: `raw/live-test/${run}.png`,
  jpeg: `raw/live-test/${run}.jpg`,
};

const uploadUrl = (key: string) =>
  presignUpload(env, { key, contentType, contentLength: body.byteLength });
const signed = (
  method: "GET" | "HEAD" | "DELETE",
  key: string,
  headers: Record<string, string> = {},
) => presign(env, { method, key, expiresInSeconds: 60, headers });

async function put(key: string, bytes = body, type = contentType) {
  return fetch(await uploadUrl(key), {
    method: "PUT",
    headers: { "content-type": type, origin },
    body: bytes,
  });
}
async function head(key: string) {
  return fetch(await signed("HEAD", key), { method: "HEAD" });
}
/** Sends what a browser sends before a cross-origin PUT. */
async function preflight(from: string) {
  return fetch(await uploadUrl(keys.raw), {
    method: "OPTIONS",
    headers: {
      origin: from,
      "access-control-request-method": "PUT",
      "access-control-request-headers": "content-type",
    },
  });
}
const allowedOrigin = (response: Response) =>
  response.headers.get("access-control-allow-origin");

afterAll(async () => {
  for (const key of Object.values(keys)) {
    const response = await fetch(await signed("DELETE", key), {
      method: "DELETE",
    });
    expect(response.ok, `delete ${key}: ${response.status}`).toBe(true);
  }
});

describe("CORS", { timeout: 30_000 }, () => {
  it("answers the upload preflight for the app origin", async () => {
    const response = await preflight(origin);
    expect(response.status, "apply infra/r2/cors.json").toBeLessThan(300);
    expect(allowedOrigin(response)).toBe(origin);
    expect(response.headers.get("access-control-allow-methods")).toContain(
      "PUT",
    );
    expect(
      response.headers.get("access-control-allow-headers")?.toLowerCase(),
    ).toContain("content-type");
  });

  it("gives a foreign origin no permission", async () => {
    expect(allowedOrigin(await preflight(foreignOrigin))).toBeNull();
    const read = await fetch(await signed("GET", keys.raw), {
      headers: { origin: foreignOrigin },
    });
    expect(allowedOrigin(read)).toBeNull();
  });
});

describe("uploads", { timeout: 30_000 }, () => {
  it.each([
    ["one byte more", new Uint8Array(body.byteLength + 1), contentType],
    ["one byte less", new Uint8Array(body.byteLength - 1), contentType],
    ["another type", body, "text/html"],
  ])("rejects %s than was signed", async (_name, bytes, type) => {
    const response = await put(keys.rejected, bytes, type);
    expect(response.status).toBe(403);
    expect((await head(keys.rejected)).status).toBe(404);
  });

  it("rejects a chunked upload, which declares no size", async () => {
    const init: RequestInit & { duplex: "half" } = {
      method: "PUT",
      headers: { "content-type": contentType },
      body: new Blob([new Uint8Array(body.byteLength + 1)]).stream(),
      duplex: "half",
    };
    const response = await fetch(await uploadUrl(keys.rejected), init);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.status).toBeLessThan(500);
    expect((await head(keys.rejected)).status).toBe(404);
  });

  it.each(["raw", "derived"] as const)(
    "accepts the exact %s object and schedules its expiry",
    async (name) => {
      const response = await put(keys[name]);
      expect(response.status).toBe(200);
      expect(response.headers.get("etag")).toBeTruthy();
      expect(allowedOrigin(response)).toBe(origin);

      const stored = await head(keys[name]);
      expect(stored.status).toBe(200);
      expect(stored.headers.get("content-length")).toBe(String(body.byteLength));
      expect(stored.headers.get("content-type")).toBe(contentType);

      const expiry = stored.headers.get("x-amz-expiration") ?? "";
      const date = /expiry-date="([^"]+)"/.exec(expiry)?.[1] ?? "";
      const days = (Date.parse(date) - Date.now()) / 86_400_000;
      expect(days, `apply infra/r2/lifecycle.json, got "${expiry}"`).toSatisfy(
        // Stores may round the date up to the next midnight.
        (value: number) => value > 6.9 && value < 8.1,
      );
    },
  );
});

describe("pictures", { timeout: 30_000 }, () => {
  it.each([
    [keys.png, "image/png", "image/jpeg"],
    [keys.jpeg, "image/jpeg", "image/svg+xml"],
  ])("accepts %s only as %s with its exact size", async (key, type, otherType) => {
    const url = await presignUpload(env, { key, contentType: type, contentLength: body.byteLength });
    const send = (bytes: Uint8Array<ArrayBuffer>, contentType: string) =>
      fetch(url, { method: "PUT", headers: { "content-type": contentType, origin }, body: bytes });
    expect((await send(body, otherType)).status).toBe(403);
    expect((await send(new Uint8Array(body.byteLength + 1), type)).status).toBe(403);
    expect((await head(key)).status).toBe(404);
    expect((await send(body, type)).status).toBe(200);
    const stored = await head(key);
    expect(stored.headers.get("content-type")).toBe(type);
    expect(stored.headers.get("content-length")).toBe(String(body.byteLength));
  });
});

describe("reads", { timeout: 30_000 }, () => {
  it("returns a byte range the browser can read", async () => {
    const response = await fetch(await signed("GET", keys.raw), {
      headers: { range: "bytes=0-1", origin },
    });
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe(
      `bytes 0-1/${body.byteLength}`,
    );
    expect(await response.text()).toBe("re");
    expect(allowedOrigin(response)).toBe(origin);
    const exposed = response.headers.get("access-control-expose-headers");
    for (const name of ["etag", "accept-ranges", "content-range"]) {
      expect(exposed?.toLowerCase()).toContain(name);
    }
  });

  it("serves only the verified ETag", async () => {
    const etag = (await head(keys.raw)).headers.get("etag") ?? "";
    const get = async (value: string) => {
      const headers = { "if-match": value };
      return fetch(await signed("GET", keys.raw, headers), { headers });
    };
    expect((await get(etag)).status).toBe(200);
    expect((await get('"00000000000000000000000000000000"')).status).toBe(412);
  });

  it("denies unsigned access and a URL signed for another method", async () => {
    const url = await signed("GET", keys.raw);
    const unsigned = await fetch(url.slice(0, url.indexOf("?")));
    expect([400, 401, 403]).toContain(unsigned.status);
    expect((await fetch(url, { method: "HEAD" })).status).toBe(403);
  });
});
