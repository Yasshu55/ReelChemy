// Applies the migrations to the Neon test branch in DATABASE_URL and races real
// connections. It creates one test user and deletes it again. Run it by name:
//   pnpm exec vitest run tests/refresh.live.test.ts
import { beforeAll } from "vitest";
import { createDb } from "../src/db/client.ts";
import { migrateTestBranch, readLiveEnv } from "./neon.ts";
import { describeSessions } from "./sessions.ts";

const env = readLiveEnv();

beforeAll(() => migrateTestBranch(env.DATABASE_URL), 60_000);

describeSessions(env, createDb(env.DATABASE_URL));
