// Applies the migrations to the Neon test branch in DATABASE_URL and races real
// connections. Storage and the worker are stand-ins, so R2 and the speech
// providers are never contacted. It deletes its own rows. Run it by name:
//   pnpm exec vitest run tests/history.live.test.ts
import { beforeAll } from "vitest";
import { createDb } from "../src/db/client.ts";
import { describeHistory } from "./history.ts";
import { migrateTestBranch, readLiveEnv } from "./neon.ts";

const env = readLiveEnv();

beforeAll(() => migrateTestBranch(env.DATABASE_URL), 60_000);

describeHistory(env, createDb(env.DATABASE_URL));
