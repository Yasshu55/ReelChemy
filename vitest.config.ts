import { configDefaults, defineConfig } from "vitest/config";

// Live tests need real credentials, so they run only when named explicitly,
// e.g. `pnpm exec vitest run tests/db.live.test.ts`.
const liveRequested = process.argv.some((arg) => arg.includes(".live."));

export default defineConfig({
  test: {
    environment: "node",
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
