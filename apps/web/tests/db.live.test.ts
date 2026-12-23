// Applies the migrations to the Neon test branch in DATABASE_URL and checks its
// constraints. Every check rolls back, so no rows are kept. Run it by name:
//   pnpm exec vitest run tests/db.live.test.ts
import { neon } from "@neondatabase/serverless";
import { beforeAll, expect, it } from "vitest";
import { createDb } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";
import { describeConstraints } from "./constraints.ts";
import {
  expectedTables,
  migrateTestBranch,
  publicTables,
  readLiveEnv,
} from "./neon.ts";

const { DATABASE_URL } = readLiveEnv();
const sql = neon(DATABASE_URL);

beforeAll(() => migrateTestBranch(DATABASE_URL), 60_000);

it("has every table, readable through the app's client", async () => {
  expect(await publicTables(DATABASE_URL)).toEqual(expectedTables);
  const rows = await createDb(DATABASE_URL).select().from(schema.projects).limit(1);
  expect(Array.isArray(rows)).toBe(true);
}, 30_000);

describeConstraints((statements) =>
  sql.transaction(statements.map((statement) => sql.query(statement))),
);
