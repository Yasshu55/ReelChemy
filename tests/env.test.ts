import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { fakeAuthSettings } from "../apps/web/tests/fixtures.ts";
import { parseWebEnv } from "../apps/web/src/lib/env.ts";
import { checkSettings, pnpmCandidates } from "../scripts/doctor.ts";
import { parseCloudEnv, parseWorkerEnv } from "../workers/media-worker/src/env.ts";

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "..");
const r2 = {
  R2_ACCOUNT_ID: "a".repeat(32),
  R2_ACCESS_KEY_ID: "b".repeat(32),
  R2_SECRET_ACCESS_KEY: "c".repeat(64),
  R2_BUCKET: "reelchemy-test",
};
const databasePassword = "db-password-that-must-not-print";
const required = {
  ...r2,
  ...fakeAuthSettings(),
  DATABASE_URL: `postgresql://app:${databasePassword}@db.example.com/app`,
};
const dev = {
  NODE_ENV: "development",
  APP_ORIGIN: "http://localhost:3000",
  ...required,
};

const defaults = { INGEST_DEADLINE_SECONDS: 900, RENDER_DEADLINE_SECONDS: 1800, LLM_REASONING: "high", LOCAL_CLI_PORT: 4101 };

describe("web settings", () => {
  it("requires a loopback worker, separate keys and a sane deadline", () => {
    const changed = (values: Record<string, string>) => () =>
      parseWebEnv({ ...dev, ...values });
    expect(changed({ WORKER_ORIGIN: "http://192.168.1.5:4100" })).toThrow(
      "WORKER_ORIGIN: must use https",
    );
    expect(
      changed({ WORKER_CALLBACK_KEY: dev.WORKER_DISPATCH_KEY }),
    ).toThrow("WORKER_CALLBACK_KEY: must differ");
    for (const value of ["59", "3601", "90.5", "soon"]) {
      for (const name of ["INGEST_DEADLINE_SECONDS", "RENDER_DEADLINE_SECONDS"]) {
        expect(changed({ [name]: value })).toThrow(`${name}: must be`);
      }
    }
    expect(changed({ INGEST_DEADLINE_SECONDS: "120" })()).toMatchObject({
      INGEST_DEADLINE_SECONDS: 120,
    });
  });

  it("takes a list of speech providers that holds the default", () => {
    expect(parseWebEnv({ ...dev, STT_PROVIDERS: "whisper, deepgram" }).STT_PROVIDERS).toEqual(["deepgram", "whisper"]);
    expect(() => parseWebEnv({ ...dev, STT_PROVIDERS: "deepgram,other" })).toThrow("STT_PROVIDERS: must be a list such as deepgram,whisper");
    expect(() => parseWebEnv({ ...dev, STT_PROVIDERS: "whisper" })).toThrow("STT_PROVIDERS: must include the default");
    expect(parseWebEnv({ ...dev, STT_PROVIDER: "whisper", STT_PROVIDERS: "whisper" }).STT_PROVIDER).toBe("whisper");
  });

  it("takes a contact for Wikimedia that fits in a header", () => {
    const contact = (value: string) => () => parseWebEnv({ ...dev, WIKIMEDIA_CONTACT: value }).WIKIMEDIA_CONTACT;
    for (const good of ["someone+app@example.org", "https://example.org/contact?a=1"]) expect(contact(good)()).toBe(good);
    expect(contact("")()).toBeUndefined();
    for (const bad of ["someone", "http://example.org", "a@example.org\r\nx: y", "a@example.org)", "https://example.org/(x)"]) expect(contact(bad)).toThrow("WIKIMEDIA_CONTACT: must be an email address or an https address");
  });

  it("takes a callback address only with https", () => {
    const WORKER_CALLBACK_ORIGIN = "https://tunnel.example";
    expect(parseWebEnv({ ...dev, WORKER_CALLBACK_ORIGIN })).toMatchObject({ WORKER_CALLBACK_ORIGIN });
    expect(() => parseWebEnv({ ...dev, WORKER_CALLBACK_ORIGIN: "http://localhost:3000" })).toThrow(
      "WORKER_CALLBACK_ORIGIN: must use https",
    );
  });

  it("accepts plain http on localhost in development", () => {
    expect(parseWebEnv({ ...dev, UNRELATED: "x" })).toEqual({
      ...dev,
      ...defaults,
    });
  });

  it("requires https in production", () => {
    const env = { ...dev, NODE_ENV: "production" };
    expect(() => parseWebEnv(env)).toThrow("APP_ORIGIN: must use https");
    const app = { ...env, APP_ORIGIN: "https://app.example.com" };
    expect(() => parseWebEnv(app)).toThrow("WORKER_ORIGIN: must use https");
    const https = { ...app, WORKER_ORIGIN: "https://worker.example.com" };
    expect(parseWebEnv(https)).toEqual({ ...https, ...defaults });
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

  it.each([
    "https://app:pw@db.example.com/app",
    "postgresql://db.example.com/app",
    "postgresql://app@db.example.com/app",
    "postgresql://app:pw@db.example.com",
  ])("rejects the incomplete database URL %s", (url) => {
    expect(() => parseWebEnv({ ...dev, DATABASE_URL: url })).toThrow(
      "DATABASE_URL: must be",
    );
  });

  it("rejects a private key inside the published set", () => {
    const keys = JSON.stringify({ keys: [JSON.parse(dev.JWT_PRIVATE_KEY)] });
    expect(() => parseWebEnv({ ...dev, JWT_PUBLIC_KEYS: keys })).toThrow(
      "JWT_PUBLIC_KEYS: must be",
    );
  });

  it("requires the published set to match the signing key", () => {
    const other = fakeAuthSettings();
    expect(() =>
      parseWebEnv({ ...dev, JWT_PUBLIC_KEYS: other.JWT_PUBLIC_KEYS }),
    ).toThrow("JWT_PUBLIC_KEYS: must include the active key");
    expect(() => parseWebEnv({ ...dev, JWT_ACTIVE_KID: "other" })).toThrow(
      "JWT_PRIVATE_KEY: must have the active key ID",
    );
  });

  it.each(Object.keys(required))("requires a well-formed %s", (name) => {
    expect(() => parseWebEnv({ ...dev, [name]: "" })).toThrow(
      `${name}: missing`,
    );
    const bad = "Not/Valid";
    expect(() => parseWebEnv({ ...dev, [name]: bad })).toThrow(
      `${name}: must be`,
    );
    expect(() => parseWebEnv({ ...dev, [name]: bad })).not.toThrow(bad);
  });
});

describe("worker settings", () => {
  const worker = {
    APP_ORIGIN: dev.APP_ORIGIN,
    R2_ACCOUNT_ID: dev.R2_ACCOUNT_ID,
    R2_BUCKET: dev.R2_BUCKET,
    WORKER_DISPATCH_KEY: dev.WORKER_DISPATCH_KEY,
    WORKER_CALLBACK_KEY: dev.WORKER_CALLBACK_KEY,
  };

  it("defaults to production and tools on PATH", () => {
    expect(parseWorkerEnv({ ...worker, FFMPEG_PATH: "" })).toEqual({
      NODE_ENV: "production",
      FFMPEG_PATH: "ffmpeg",
      FFPROBE_PATH: "ffprobe",
      WORKER_PORT: 4100,
      LOCAL_CLI_PORT: 4101,
      ...worker,
    });
  });

  it("does not need a speech key to start, but checks its form", () => {
    expect(parseWorkerEnv(worker)).not.toHaveProperty("DEEPGRAM_API_KEY");
    expect(parseWorkerEnv(worker)).not.toHaveProperty("SARVAM_API_KEY");
    expect(() => parseWorkerEnv({ ...worker, SARVAM_API_KEY: "a b" })).toThrow(
      "SARVAM_API_KEY: must be",
    );
    expect(() => parseWorkerEnv({ ...worker, DEEPGRAM_API_KEY: "a b" })).toThrow(
      "DEEPGRAM_API_KEY: must be",
    );
  });

  it("rejects an unknown NODE_ENV", () => {
    expect(() => parseWorkerEnv({ ...worker, NODE_ENV: "staging" })).toThrow("NODE_ENV");
  });
});

describe("cloud worker settings", () => {
  const cloud = { ...dev, NODE_ENV: "production", APP_ORIGIN: "https://app.example", RENDER_CONCURRENCY: "6" };
  it("needs https and refuses anything for development", () => {
    expect(parseCloudEnv(cloud)).toMatchObject({ RENDER_CONCURRENCY: 6, NODE_ENV: "production" });
    for (const [name, value] of [["APP_ORIGIN", "http://localhost:3000"], ["NODE_ENV", "development"], ["ALLOW_LOCAL_CLI_LLM", "true"], ["RENDER_CONCURRENCY", "0"]] as const) {
      expect(() => parseCloudEnv({ ...cloud, [name]: value })).toThrow(`${name}:`);
    }
  });
});

describe("worker keys and origin", () => {
  it.each([
    "APP_ORIGIN",
    "R2_ACCOUNT_ID",
    "R2_BUCKET",
    "WORKER_DISPATCH_KEY",
    "WORKER_CALLBACK_KEY",
  ])(
    "requires a well-formed %s",
    (name) => {
      expect(() => parseWorkerEnv({ ...dev, [name]: "" })).toThrow(
        `${name}: missing`,
      );
      expect(() => parseWorkerEnv({ ...dev, [name]: "Not/Valid" })).toThrow(
        `${name}: must be`,
      );
    },
  );

  it("requires separate keys", () => {
    const same = { ...dev, WORKER_CALLBACK_KEY: dev.WORKER_DISPATCH_KEY };
    expect(() => parseWorkerEnv(same)).toThrow("must differ");
  });
});

describe("doctor", () => {
  const secret = "s3cr3t-value-that-must-not-print";

  it("names bad and missing settings without their values", async () => {
    const checks = await checkSettings({
      ...required,
      APP_ORIGIN: secret,
      R2_SECRET_ACCESS_KEY: secret,
      DEEPGRAM_API_KEY: secret,
    });
    const text = JSON.stringify(checks);
    expect(text).not.toContain(secret);
    expect(text).toContain("APP_ORIGIN: must be an exact origin");
    expect(text).toContain("R2_SECRET_ACCESS_KEY: must be 64");
    expect(text).toContain('"missing SARVAM_API_KEY"');
    expect(checks.find((c) => c.name === "Web settings")?.status).toBe("fail");
  });

  it("runs as a script, reports versions and never prints secrets", async () => {
    const { code, stdout, stderr } = await run(
      process.execPath,
      [path.join(root, "scripts", "doctor.ts")],
      { env: { ...process.env, ...dev, DEEPGRAM_API_KEY: secret } },
    ).then(
      (output) => ({ code: 0, ...output }),
      (error: { code: number; stdout: string; stderr: string }) => error,
    );
    // The doctor must fail on an unsupported Node version, and only then.
    const [major = 0, minor = 0] = process.versions.node.split(".").map(Number);
    const supported = major === 22 && minor >= 19;
    expect(stdout).toMatch(supported ? /^ok +Node\.js/m : /^fail +Node\.js/m);
    expect(stdout.match(/^fail/gm) ?? []).toHaveLength(supported ? 0 : 1);
    expect(code).toBe(supported ? 0 : 1);
    expect(stdout).toContain(process.versions.node);
    expect(stdout).toMatch(/pnpm +\d+\.\d+\.\d+/);
    expect(stdout).toContain("is writable");
    expect(stdout + stderr).not.toContain(secret);
    expect(stdout + stderr).not.toContain(databasePassword);
    expect(stdout + stderr).not.toContain(dev.GOOGLE_CLIENT_SECRET);
    expect(stdout + stderr).not.toContain(dev.AUTH_COOKIE_SECRET);
    expect(stdout + stderr).not.toContain(dev.JWT_PRIVATE_KEY);
    expect(stdout + stderr).not.toContain(dev.WORKER_DISPATCH_KEY);
    expect(stdout + stderr).not.toContain(dev.WORKER_CALLBACK_KEY);
    expect(stdout + stderr).not.toContain(r2.R2_SECRET_ACCESS_KEY);
  }, 60_000);

  it("never selects a .cmd shim on Windows", () => {
    const found = pnpmCandidates({ Path: "C:\\nowhere;D:\\none" }, "win32");
    expect(found).toEqual([]);
    expect(pnpmCandidates({}, "linux")).toEqual([
      { file: "pnpm", args: ["--version"] },
    ]);
  });
});
