import { existsSync } from "node:fs";
import path from "node:path";
import { neon, Pool } from "@neondatabase/serverless";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import * as schema from "../src/db/schema.ts";
import { parseWebEnv, type WebEnv } from "../src/lib/env.ts";

export const expectedTables: string[] = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map(getTableName)
  .sort();

export function readLiveEnv(): WebEnv {
  const envFile = path.resolve(import.meta.dirname, "../../../.env.local");
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  return parseWebEnv({ ...process.env, NODE_ENV: "test" });
}

export async function publicTables(databaseUrl: string): Promise<string[]> {
  const rows = await neon(databaseUrl)`
    select tablename from pg_tables where schemaname = 'public'`;
  return rows.map((row) => String(row.tablename)).sort();
}

export async function migrateTestBranch(databaseUrl: string): Promise<void> {
  // Never touch a database that belongs to something else.
  const foreign = (await publicTables(databaseUrl)).filter(
    (table) => !expectedTables.includes(table),
  );
  if (foreign.length > 0) {
    throw new Error(`DATABASE_URL has unrelated tables: ${foreign.join(", ")}`);
  }
  // The HTTP driver cannot hold a transaction open, so a failed migration would
  // stay half applied. This short-lived socket applies all of it or nothing.
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: path.resolve(
        import.meta.dirname,
        "../src/db/migrations",
      ),
    });
  } finally {
    await pool.end();
  }
}
