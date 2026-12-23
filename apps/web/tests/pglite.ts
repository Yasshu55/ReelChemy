import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { Db } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";

export const migrationsFolder = path.resolve(
  import.meta.dirname,
  "../src/db/migrations",
);

/** A migrated in-process Postgres. No network is used. */
export async function createTestDb() {
  const client = new PGlite();
  const db = drizzle(client, { schema, casing: "snake_case" });
  await migrate(db, { migrationsFolder });
  // The app uses only calls that both drivers share.
  return { client, db: db as unknown as Db };
}
