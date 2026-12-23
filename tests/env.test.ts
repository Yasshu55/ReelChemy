import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import { checkSettings, pnpmCandidates } from "../scripts/doctor.mjs";
import { parseWorkerEnv } from "../workers/media-worker/src/env.mjs";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");
const dev = { NODE_ENV: "development", APP_ORIGIN: "http://localhost:3000" };

describe("web settings", () => {
  it("accepts plain http on localhost in development", () => {
    expect(parseWebEnv({ ...dev, UNRELATED: "x" })).toEqual(dev);
  });

  it("requires https in production", () => {
    const env = { ...dev, NODE_ENV: "production" };
    expect(() => parseWebEnv(env)).toThrow("APP_ORIGIN: must use https");
    const https = { ...env, APP_ORIGIN: "https://app.example.com" };
    expect(parseWebEnv(https)).toEqual(https);
  });

  it("rejects plain http away from localhost", () => {
    expect(() =>
      parseWebEnv({ ...dev, APP_ORIGIN: "http://192.168.1.5:3000" }),
    ).toThrow("only on localhost");
  });

  it.each([
    "http://localhost:3000/",
    "http://localhost:3000/app",
    "HTTP://localhost:3000",
    "localhost:3000",
    "null",
    "*",
    "ftp://localhost",
  ])("rejects %s, which is not an exact origin", (origin) => {
    expect(() => parseWebEnv({ ...dev, APP_ORIGIN: origin })).toThrow(
      "exact origin",
    );
  });

  it.each([undefined, ""])("reports %j as missing", (origin) => {
    expect(() => parseWebEnv({ ...dev, APP_ORIGIN: origin })).toThrow(
      "APP_ORIGIN: missing",
    );
  });
});

describe("worker settings", () => {
  it("defaults to production and tools on PATH", () => {
    expect(parseWorkerEnv({ FFMPEG_PATH: "" })).toEqual({
      NODE_ENV: "production",
      FFMPEG_PATH: "ffmpeg",
      FFPROBE_PATH: "ffprobe",
    });
  });

  it("rejects an unknown NODE_ENV", () => {
    expect(() => parseWorkerEnv({ NODE_ENV: "staging" })).toThrow("NODE_ENV");
  });
});

describe("doctor", () => {
  const secret = "s3cr3t-value-that-must-not-print";

  it("names bad and missing settings without their values", async () => {
    const checks = await checkSettings({
      APP_ORIGIN: secret,
      R2_SECRET_ACCESS_KEY: secret,
    });
    const text = JSON.stringify(checks);
    expect(text).not.toContain(secret);
    expect(text).toContain("APP_ORIGIN: must be an exact origin");
    expect(text).toContain("missing R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_BUCKET");
    expect(checks.find((c) => c.name === "Web settings")?.status).toBe("fail");
  });

  it("runs as a script, reports versions and never prints secrets", async () => {
    const { stdout, stderr } = await run(
      process.execPath,
      [path.join(root, "scripts", "doctor.mjs")],
      {
        env: {
          ...process.env,
          NODE_ENV: "development",
          APP_ORIGIN: dev.APP_ORIGIN,
          DATABASE_URL: secret,
          R2_SECRET_ACCESS_KEY: secret,
        },
      },
    );
    expect(stdout).toContain(process.versions.node);
    expect(stdout).toMatch(/pnpm +\d+\.\d+\.\d+/);
    expect(stdout).toContain("is writable");
    expect(stdout + stderr).not.toContain(secret);
  }, 60_000);

  it("never selects a .cmd shim on Windows", () => {
    const found = pnpmCandidates({ Path: "C:\\nowhere;D:\\none" }, "win32");
    expect(found).toEqual([]);
    expect(pnpmCandidates({}, "linux")).toEqual([
      { file: "pnpm", args: ["--version"] },
    ]);
  });
});
