import path from "node:path";
import { pathToFileURL } from "node:url";
import { defineConfig } from "@playwright/test";
import { fakeAuthSettings } from "./apps/web/tests/fixtures.ts";
import live from "./playwright.live.config.ts";
import { STAND_IN } from "./tests/fixtures/offline-fetch.ts";
import { findRenderBrowser } from "./tests/fixtures/render-browser.ts";

// Runs every browser test against stand-ins, for free. No request leaves this
// machine, and nothing in .env.local is used:
//   pnpm exec playwright test
if (process.env.E2E_OFFLINE !== "1") {
  // Playwright's worker processes load this file again and keep these values.
  Object.assign(process.env, {
    ...fakeAuthSettings(),
    ...findRenderBrowser(),
    E2E_OFFLINE: "1",
    APP_ORIGIN: "http://localhost:3000",
    DATABASE_URL: "postgresql://app:pw@db.offline.example/app",
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "b".repeat(32),
    R2_SECRET_ACCESS_KEY: "c".repeat(64),
    R2_BUCKET: "reelchemy-offline",
    DEEPGRAM_API_KEY: "offline-deepgram-key",
    SARVAM_API_KEY: "offline-sarvam-key-0",
    LLM_PROVIDER: "openai",
    LLM_MODEL: "offline-model",
    OPENAI_API_KEY: "offline-openai-key-0",
    LANGFUSE_BASE_URL: "https://langfuse.offline.example",
    LANGFUSE_PROJECT_ID: "offline-project",
    LANGFUSE_SECRET_KEY: "offline-langfuse-key",
    NEXT_TELEMETRY_DISABLED: "1",
  });
}
const preload = pathToFileURL(
  path.join(import.meta.dirname, "tests/fixtures/offline-fetch.ts"),
).href;

export default defineConfig({
  // Not defineConfig(live, ...), which would also start the live server.
  ...live,
  testMatch: "*.spec.ts",
  webServer: [
    {
      command: "node tests/fixtures/stand-in.ts",
      url: `${STAND_IN}/health`,
      reuseExistingServer: false,
    },
    {
      command: "node scripts/dev.ts",
      url: "http://localhost:3000/login",
      reuseExistingServer: false,
      timeout: 120_000,
      env: { NODE_OPTIONS: `--import=${preload}` },
    },
  ],
});
