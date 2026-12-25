// Runs the real migration on an in-process Postgres. No network is used.
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getTableName, is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, expect, it } from "vitest";
import * as schema from "../src/db/schema.ts";
import { describeConstraints } from "./constraints.ts";

const client = new PGlite();
const db = drizzle(client, { schema, casing: "snake_case" });
const migrationsFolder = path.resolve(import.meta.dirname, "../src/db/migrations");

beforeAll(() => migrate(db, { migrationsFolder }), 60_000);
afterAll(() => client.close());

it("creates every table, and applying it again changes nothing", async () => {
  await migrate(db, { migrationsFolder });
  const { rows } = await client.query<{ tablename: string }>(
    "select tablename from pg_tables where schemaname = 'public'",
  );
  const expected = Object.values(schema)
    .filter((value) => is(value, PgTable))
    .map(getTableName);
  expect(expected).toHaveLength(13);
  expect(rows.map((row) => row.tablename).sort()).toEqual(expected.sort());
});

it("maps typed columns, arrays and defaults", async () => {
  const [user] = await db
    .insert(schema.users)
    .values({ email: "a@constraint.test" })
    .returning();
  if (!user) throw new Error("no user");
  const [project] = await db
    .insert(schema.projects)
    .values({
      userId: user.id,
      title: "t",
      rawVideoKey: "raw/a/b.mp4",
      expectedBytes: 104_857_600,
      redoIds: [user.id],
      silencesJson: [{ startMs: 0, endMs: 200 }],
    })
    .returning();
  expect(project).toMatchObject({
    status: "uploading",
    sttProvider: "deepgram",
    sttMode: "default",
    expectedBytes: 104_857_600,
    redoIds: [user.id],
    silencesJson: [{ startMs: 0, endMs: 200 }],
    currentEdlVersionId: null,
  });
  await db.delete(schema.projects);
  await db.delete(schema.users);
});

describeConstraints((statements) =>
  client.transaction(async (tx) => {
    for (const statement of statements) await tx.query(statement);
  }),
);
