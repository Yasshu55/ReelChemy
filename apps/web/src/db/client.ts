import { neon } from "@neondatabase/serverless";
import { drizzle } from "drizzle-orm/neon-http";
import { getEnv } from "../lib/env.ts";
import * as schema from "./schema.ts";

// Scripts load this file without a bundler, so its imports need their ending.

/**
 * Each query is one HTTPS request, so nothing is held open between requests.
 * Workers forbid sharing a connection across them. For several statements that
 * must succeed together, use `db.batch`, which runs as one transaction.
 */
export function createDb(databaseUrl: string) {
  return drizzle(neon(databaseUrl), { schema, casing: "snake_case" });
}

export type Db = ReturnType<typeof createDb>;

export function getDb(): Db {
  return createDb(getEnv().DATABASE_URL);
}
