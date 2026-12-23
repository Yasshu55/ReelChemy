import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "drizzle-kit";

// drizzle-kit runs from apps/web, through the db:* scripts.
const envFile = path.resolve("../../.env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./src/db/migrations",
  casing: "snake_case",
  // Only db:migrate connects. Generating a migration needs no database.
  dbCredentials: { url: process.env.DATABASE_URL ?? "" },
});
