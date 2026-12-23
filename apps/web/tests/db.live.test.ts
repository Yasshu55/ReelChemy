// Applies the migrations to the Neon test branch in DATABASE_URL and checks its
// constraints. Every check rolls back, so no rows are kept. Run it by name:
//   pnpm exec vitest run tests/db.live.test.ts
import { existsSync } from "node:fs";
import path from "node:path";
import { neon, Pool } from "@neondatabase/serverless";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/neon-serverless";
import { migrate } from "drizzle-orm/neon-serverless/migrator";
import { beforeAll, expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";
import { parseWebEnv } from "../src/lib/env.ts";
import { describeConstraints } from "./constraints.ts";

const envFile = path.resolve(import.meta.dirname, "../../../.env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const { DATABASE_URL } = parseWebEnv({ ...process.env, NODE_ENV: "test" });

const sql = neon(DATABASE_URL);
const expected: string[] = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map(getTableName)
  .sort();
async function publicTables(): Promise<string[]> {
  const rows = await sql`
    select tablename from pg_tables where schemaname = 'public'`;
  return rows.map((row) => String(row.tablename)).sort();
}

beforeAll(async () => {
  // Never touch a database that belongs to something else.
  const foreign = (await publicTables()).filter((t) => !expected.includes(t));
  if (foreign.length > 0) {
    throw new Error(`DATABASE_URL has unrelated tables: ${foreign.join(", ")}`);
  }
  // The HTTP driver cannot hold a transaction open, so a failed migration would
  // stay half applied. This short-lived socket applies all of it or nothing.
  const pool = new Pool({ connectionString: DATABASE_URL, max: 1 });
  try {
    await migrate(drizzle(pool), {
      migrationsFolder: path.resolve(import.meta.dirname, "../src/db/migrations"),
    });
  } finally {
    await pool.end();
  }
}, 60_000);

it("has every table, readable through the app's client", async () => {
  expect(await publicTables()).toEqual(expected);
  const rows = await createDb(DATABASE_URL).select().from(schema.projects).limit(1);
  expect(Array.isArray(rows)).toBe(true);
}, 30_000);

describeConstraints((statements) =>
  sql.transaction(statements.map((statement) => sql.query(statement))),
);
