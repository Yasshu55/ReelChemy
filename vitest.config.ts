import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

// Live tests need real credentials, so they run only when named explicitly,
// e.g. `pnpm exec vitest run tests/db.live.test.ts`.
const liveRequested = process.argv.some((arg) => arg.includes(".live."));

export default defineConfig({
  // Matches the path alias in apps/web/tsconfig.json.
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "apps/web/src") },
  },
  test: {
    environment: "node",
    // The log of a test that passed only hides the others.
    silent: "passed-only",
    include: [
      "tests/**/*.test.{ts,tsx}",
      "{apps,packages,workers}/*/tests/**/*.test.{ts,tsx}",
    ],
    exclude: [
      ...configDefaults.exclude,
      ...(liveRequested ? [] : ["**/*.live.test.*"]),
    ],
  },
});
