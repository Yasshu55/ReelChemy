import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db/client.ts";
import { rateLimits, refreshTokens, users } from "../src/db/schema.ts";
import { verifyAccessToken } from "../src/lib/auth.ts";
import type { WebEnv } from "../src/lib/env.ts";
import { respond } from "../src/lib/http.ts";
import {
  createSession,
  endSession,
  refreshSession,
  SESSION_TTL_SECONDS,
  sha256,
} from "../src/lib/refresh.ts";
import { createSessionClient } from "../src/lib/session-client.ts";

/** Session checks against a migrated database. They delete their own rows. */
export function describeSessions(env: WebEnv, db: Db) {
  const userId = randomUUID();
  const context = { env, db };

  const cookieValue = (cookies: string[], name: string) =>
    cookies
      .find((cookie) => cookie.startsWith(`${name}=`))
      ?.split(";")[0]
      ?.slice(name.length + 1) ?? "";
  const login = async () =>
    cookieValue(await createSession(context, userId), "rc_refresh");
  const request = (path: string, token: string, origin = env.APP_ORIGIN) =>
    new Request(`${env.APP_ORIGIN}/api/auth/${path}`, {
      method: "POST",
      headers: {
        origin,
        cookie: `rc_refresh=${token}`,
        "cf-connecting-ip": userId,
      },
    });
  const refresh = async (token: string) => {
    const response = await respond(() =>
      refreshSession(request("refresh", token), context),
    );
    const cookies = response.headers.getSetCookie();
    return {
      status: response.status,
      access: cookieValue(cookies, "rc_access"),
      next: cookieValue(cookies, "rc_refresh"),
      cookies,
    };
  };
  const familyOf = async (token: string) => {
    const [row] = await db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, await sha256(token)));
    if (!row) throw new Error("token not stored");
    return db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.familyId, row.familyId));
  };

  describe("sessions", { timeout: 30_000 }, () => {
    beforeAll(async () => {
      await db
        .insert(users)
        .values({ id: userId, email: `${userId}@session.test` });
    }, 30_000);
    afterAll(async () => {
      await db.delete(refreshTokens).where(eq(refreshTokens.userId, userId));
      await db
        .delete(rateLimits)
        .where(eq(rateLimits.bucket, `refresh:${userId}`));
      await db.delete(users).where(eq(users.id, userId));
    }, 30_000);

    it("rotates into a working session and stores only hashes", async () => {
      const token = await login();
      const result = await refresh(token);
      expect(result.status).toBe(204);
      expect(await verifyAccessToken(env, result.access)).toBe(userId);
      expect(result.next).toHaveLength(43);
      expect(result.next).not.toBe(token);
      const family = await familyOf(token);
      expect(family).toHaveLength(2);
      expect(JSON.stringify(family)).not.toContain(token);
      expect(JSON.stringify(family)).not.toContain(result.next);
    });

    it("gives two racing requests one successor, then ends the family", async () => {
      const token = await login();
      const results = await Promise.all([refresh(token), refresh(token)]);
      expect(results.map((r) => r.status).sort()).toEqual([204, 401]);

      const family = await familyOf(token);
      expect(family).toHaveLength(2);
      expect(family.every((row) => row.revokedAt !== null)).toBe(true);
      const winner = results.find((r) => r.status === 204);
      expect((await refresh(winner?.next ?? "")).status).toBe(401);
      const loser = results.find((r) => r.status === 401);
      expect(loser?.cookies).toHaveLength(2);
      expect(loser?.cookies.every((c) => c.includes("Max-Age=0"))).toBe(true);
    });

    it("ends every descendant when an old token returns", async () => {
      const first = await login();
      const second = (await refresh(first)).next;
      const third = (await refresh(second)).next;
      expect((await refresh(first)).status).toBe(401);
      expect((await refresh(third)).status).toBe(401);
      expect(await familyOf(first)).toHaveLength(3);
    });

    it("keeps separate logins independent", async () => {
      const [phone, laptop] = [await login(), await login()];
      await refresh(phone);
      expect((await refresh(phone)).status).toBe(401);
      expect((await refresh(laptop)).status).toBe(204);
    });

    it("never extends the family deadline", async () => {
      const token = await login();
      const deadline = new Date(Date.now() + 60_000);
      await db
        .update(refreshTokens)
        .set({ expiresAt: deadline })
        .where(eq(refreshTokens.tokenHash, await sha256(token)));
      const result = await refresh(token);
      const cookie = result.cookies.find((c) => c.startsWith("rc_refresh="));
      const maxAge = Number(/Max-Age=(\d+)/.exec(cookie ?? "")?.[1]);
      expect(maxAge).toBeGreaterThan(0);
      expect(maxAge).toBeLessThanOrEqual(60);
      expect(maxAge).toBeLessThan(SESSION_TTL_SECONDS);
      for (const row of await familyOf(token)) {
        expect(row.expiresAt).toEqual(deadline);
      }

      await db
        .update(refreshTokens)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(refreshTokens.tokenHash, await sha256(result.next)));
      expect((await refresh(result.next)).status).toBe(401);
      expect(await familyOf(token)).toHaveLength(2);
    });

    it("logs out the whole family and clears both cookies", async () => {
      const token = await login();
      const next = (await refresh(token)).next;
      const response = await endSession(request("logout", next), context);
      expect(response.status).toBe(204);
      const cookies = response.headers.getSetCookie();
      expect(cookies.map((c) => c.split(";")[0])).toEqual([
        "rc_access=",
        "rc_refresh=",
      ]);
      expect(cookies.every((c) => c.includes("Max-Age=0"))).toBe(true);
      expect((await refresh(next)).status).toBe(401);
      expect((await familyOf(token)).every((r) => r.revokedAt)).toBe(true);
    });

    it("leaves no live token when logout races a refresh", async () => {
      const token = await login();
      await Promise.all([
        refresh(token),
        endSession(request("logout", token), context),
      ]);
      expect((await familyOf(token)).every((r) => r.revokedAt)).toBe(true);
    });

    it("rejects unknown tokens and foreign origins without a change", async () => {
      expect((await refresh("unknown")).status).toBe(401);
      const token = await login();
      const foreign = request("refresh", token, "https://evil.example");
      const response = await respond(() => refreshSession(foreign, context));
      expect(response.status).toBe(403);
      expect((await refresh(token)).status).toBe(204);
    });

    it("lets several tabs refresh at once without ending the session", async () => {
      // One cookie jar and one lock queue, shared by every tab of a browser.
      let jar = await login();
      let queue: Promise<unknown> = Promise.resolve();
      let running = 0;
      let calls = 0;
      const locks = {
        request<T>(_name: string, callback: () => Promise<T>): Promise<T> {
          const result = queue.then(callback);
          queue = result.catch(() => undefined);
          return result;
        },
      };
      const fetch = async (input: string) => {
        if (input !== "/api/auth/refresh") {
          return new Response(null, { status: calls === 0 ? 401 : 200 });
        }
        calls += 1;
        running += 1;
        expect(running).toBe(1);
        const result = await refresh(jar);
        jar = result.next;
        running -= 1;
        return new Response(null, { status: result.status });
      };
      const tabs = [1, 2, 3].map(() => createSessionClient({ fetch, locks }));
      const results = await Promise.all(
        tabs.flatMap((tab) => [tab.refresh(), tab.refresh()]),
      );
      expect(results).toEqual(Array(6).fill(true));
      // Calls made together in one tab share a single request.
      expect(calls).toBe(3);
      expect((await refresh(jar)).status).toBe(204);
    });
  });
}
