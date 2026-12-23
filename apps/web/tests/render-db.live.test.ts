// Applies the migrations to the Neon test branch in DATABASE_URL and races real
// connections. The worker is a stand-in and R2 is never contacted. It deletes
// its own rows. Run it by name:
//   pnpm exec vitest run tests/render-db.live.test.ts
import { beforeAll } from "vitest";
import { createDb } from "../src/db/client.ts";
import { migrateTestBranch, readLiveEnv } from "./neon.ts";
import { describeRender } from "./render.ts";

const env = readLiveEnv();

beforeAll(() => migrateTestBranch(env.DATABASE_URL), 60_000);

describeRender(env, createDb(env.DATABASE_URL));
