import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "@playwright/test";

// The live test. It uses the Neon test branch, the R2 test bucket and paid
// speech credit, so run it only when needed. playwright.offline.config.ts runs
// the same test for free.
const envFile = path.join(import.meta.dirname, ".env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  testDir: "tests",
  testMatch: "*.live.spec.ts",
  // Never pay twice for one run.
  retries: 0,
  workers: 1,
  timeout: 12 * 60_000,
  reporter: "list",
  // Traces and videos would hold signed URLs and session cookies.
  use: {
    baseURL: "http://localhost:3000",
    // The installed Chrome, with an empty profile. Playwright's own Chromium
    // cannot play H.264.
    channel: "chrome",
    trace: "off",
    video: "off",
  },
  webServer: {
    command: "node scripts/dev.mjs",
    url: "http://localhost:3000/login",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
