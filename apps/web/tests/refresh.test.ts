// The checks of refresh.live.test.ts on an in-process Postgres. It has a single
// connection, so only the live test proves the locking under a real race.
import { afterAll, describe, expect, it } from "vitest";
import { createSessionClient } from "../src/lib/session-client.ts";
import { fakeEnv } from "./fixtures.ts";
import { createTestDb } from "./pglite.ts";
import { describeSessions } from "./sessions.ts";

const { client, db } = await createTestDb();
afterAll(() => client.close());

describeSessions(fakeEnv(), db);

describe("apiFetch", () => {
  const locks = { request: <T>(_n: string, run: () => Promise<T>) => run() };
  const client = (statuses: Record<string, number[]>) => {
    const calls: string[] = [];
    const fetch = async (input: string) => {
      calls.push(input);
      return new Response(null, { status: statuses[input]?.shift() ?? 500 });
    };
    return { calls, ...createSessionClient({ fetch, locks }) };
  };

  it("refreshes once and retries after 401", async () => {
    const tab = client({ "/api/x": [401, 200], "/api/auth/refresh": [204] });
    expect((await tab.apiFetch("/api/x")).status).toBe(200);
    expect(tab.calls).toEqual(["/api/x", "/api/auth/refresh", "/api/x"]);
  });

  it("returns the 401 when the session has ended", async () => {
    const tab = client({ "/api/x": [401], "/api/auth/refresh": [401] });
    expect((await tab.apiFetch("/api/x")).status).toBe(401);
    expect(tab.calls).toEqual(["/api/x", "/api/auth/refresh"]);
  });

  it("does not refresh for other errors", async () => {
    const tab = client({ "/api/x": [403] });
    expect((await tab.apiFetch("/api/x")).status).toBe(403);
    expect(tab.calls).toEqual(["/api/x"]);
  });
});
