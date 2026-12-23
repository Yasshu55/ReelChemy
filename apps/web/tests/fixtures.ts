import { randomBytes } from "node:crypto";
import { parseWebEnv, type WebEnv } from "../src/lib/env.ts";
import { createSigningSettings } from "../../../scripts/auth-keys.mjs";

/** Fresh keys on every call, so no key is ever stored in the repository. */
export function fakeAuthSettings() {
  const { JWT_ACTIVE_KID, JWT_PRIVATE_KEY, JWT_PUBLIC_KEYS } =
    createSigningSettings();
  if (!JWT_ACTIVE_KID || !JWT_PRIVATE_KEY || !JWT_PUBLIC_KEYS) {
    throw new Error("incomplete signing settings");
  }
  return {
    JWT_ISSUER: "http://localhost:3000",
    JWT_AUDIENCE: "reelchemy-test",
    JWT_ACTIVE_KID,
    JWT_PRIVATE_KEY,
    JWT_PUBLIC_KEYS,
    AUTH_COOKIE_SECRET: randomBytes(32).toString("base64url"),
    WORKER_ORIGIN: "http://127.0.0.1:4100",
    WORKER_DISPATCH_KEY: randomBytes(32).toString("base64url"),
    WORKER_CALLBACK_KEY: randomBytes(32).toString("base64url"),
    GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "google-secret-that-must-not-print",
  };
}

export function fakeEnv(overrides: Record<string, string> = {}): WebEnv {
  return parseWebEnv({
    NODE_ENV: "test",
    APP_ORIGIN: "http://localhost:3000",
    DATABASE_URL: "postgresql://app:pw@db.example.com/app",
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
    R2_BUCKET: "reelchemy-test",
    ...fakeAuthSettings(),
    ...overrides,
  });
}
