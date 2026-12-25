// Google is replaced by a local fake that checks PKCE and signs real ID tokens.
import { eq } from "drizzle-orm";
import {
  createLocalJWKSet,
  exportJWK,
  generateKeyPair,
  type JWTPayload,
  SignJWT,
} from "jose";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import LoginPage from "../src/app/(auth)/login/page.tsx";
import DashboardPage from "../src/app/dashboard/page.tsx";
import HomePage from "../src/app/page.tsx";
import { authAttempts, rateLimits, refreshTokens, users } from "../src/db/schema.ts";
import { signAccessToken, verifyAccessToken } from "../src/lib/auth.ts";
import {
  finishGoogleLogin,
  type Google,
  startGoogleLogin,
} from "../src/lib/google.ts";
import { sha256 } from "../src/lib/refresh.ts";
import { fakeEnv } from "./fixtures.ts";
import { createTestDb } from "./pglite.ts";

const pageCookies = vi.hoisted(() => new Map<string, string>());
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = pageCookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));
// The dashboard lists projects, so it needs the in-process database.
vi.mock("../src/db/client.ts", () => ({ getDb: () => db }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
  redirect: (url: string) => {
    throw new Error(`redirect ${url}`);
  },
}));

const env = fakeEnv();
const { client, db } = await createTestDb();
const context = { env, db };
afterAll(() => client.close());
beforeEach(async () => {
  for (const table of [refreshTokens, users, authAttempts, rateLimits]) {
    await db.delete(table);
  }
});

const { publicKey, privateKey } = await generateKeyPair("RS256");
const foreignKey = (await generateKeyPair("RS256")).privateKey;
const keys = createLocalJWKSet({
  keys: [{ ...(await exportJWK(publicKey)), kid: "g1", alg: "RS256" }],
});

/** Starts a login the way a browser would. */
async function start() {
  const response = await startGoogleLogin(
    new Request(`${env.APP_ORIGIN}/api/auth/google`),
    context,
  );
  const location = new URL(response.headers.get("location") ?? "");
  const setCookies = response.headers.getSetCookie();
  return {
    location,
    query: Object.fromEntries(location.searchParams),
    setCookies,
    cookie: setCookies[0]?.split(";")[0] ?? "",
  };
}
type Login = Awaited<ReturnType<typeof start>>;

interface FakeOptions {
  claims?: JWTPayload;
  signer?: CryptoKey;
  /** The challenge Google recorded, if not this login's own. */
  challenge?: string;
}
function fakeGoogle(login: Login, options: FakeOptions = {}) {
  const fetch = vi.fn<Google["fetch"]>(async (_input, init) => {
    const body = new URLSearchParams(String(init?.body));
    const challenge = options.challenge ?? login.query.code_challenge;
    if ((await sha256(body.get("code_verifier") ?? "")) !== challenge) {
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      azp: env.GOOGLE_CLIENT_ID,
      sub: "google-1",
      email: "Person@Example.com",
      email_verified: true,
      name: "Person",
      nonce: login.query.nonce,
      iat: now,
      exp: now + 3600,
      ...options.claims,
    })
      .setProtectedHeader({ alg: "RS256", kid: "g1" })
      .sign(options.signer ?? privateKey);
    return Response.json({ id_token: token });
  });
  return { fetch, keys } satisfies Google;
}

async function finish(
  login: Login,
  google: Google = fakeGoogle(login),
  query: Record<string, string> = { code: "abc" },
  cookie = login.cookie,
) {
  const params = new URLSearchParams({
    state: login.query.state ?? "",
    ...query,
  });
  const response = await finishGoogleLogin(
    new Request(`${env.APP_ORIGIN}/api/auth/google/callback?${params}`, {
      headers: { cookie },
    }),
    context,
    google,
  );
  const cookies = Object.fromEntries(
    response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0]?.split("=") ?? []),
  ) as Record<string, string>;
  return {
    location: response.headers.get("location")?.replace(env.APP_ORIGIN, ""),
    cookies,
  };
}

describe("starting a login", () => {
  it("sends Google a PKCE challenge, state and nonce", async () => {
    const login = await start();
    expect(login.location.origin).toBe("https://accounts.google.com");
    expect(login.query).toMatchObject({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: "http://localhost:3000/api/auth/google/callback",
      response_type: "code",
      scope: "openid email profile",
      code_challenge_method: "S256",
    });
    for (const name of ["state", "nonce", "code_challenge"]) {
      expect(login.query[name]).toHaveLength(43);
    }
  });

  it("keeps the attempt secret, short and limited to its own path", async () => {
    const login = await start();
    expect(login.setCookies).toHaveLength(1);
    const cookie = login.setCookies[0] ?? "";
    expect(cookie).toContain("Path=/api/auth/google;");
    expect(cookie).toContain("Max-Age=600;");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).not.toContain(login.query.state);
    expect(cookie).not.toContain(login.query.nonce);
    const [row] = await db.select().from(authAttempts);
    expect(row?.stateHash).toBe(await sha256(login.query.state ?? ""));
  });

  it("limits attempts per address", async () => {
    for (let i = 0; i < 30; i += 1) await start();
    const blocked = await start();
    expect(blocked.location.href).toBe(
      "http://localhost:3000/login?error=rate_limited",
    );
    const other = await startGoogleLogin(
      new Request(env.APP_ORIGIN, { headers: { "cf-connecting-ip": "1.2.3.4" } }),
      context,
    );
    expect(other.headers.get("location")).toContain("accounts.google.com");
  });
});

describe("finishing a login", () => {
  it("creates the user and a working session", async () => {
    const login = await start();
    const google = fakeGoogle(login);
    const result = await finish(login, google);
    expect(result.location).toBe("/dashboard");
    expect(google.fetch).toHaveBeenCalledOnce();
    expect(google.fetch.mock.calls[0]?.[0]).toBe(
      "https://oauth2.googleapis.com/token",
    );
    const [user] = await db.select().from(users);
    expect(user).toMatchObject({
      email: "person@example.com",
      googleSub: "google-1",
      passwordHash: null,
    });
    expect(await verifyAccessToken(env, result.cookies.rc_access ?? "")).toBe(
      user?.id,
    );
    expect(result.cookies.rc_refresh).toHaveLength(43);
    expect(result.cookies.rc_oauth).toBe("");
  });

  it("finds a returning user by Google ID, even after an email change", async () => {
    await finish(await start());
    const login = await start();
    const claims = { email: "new@example.com" };
    const result = await finish(login, fakeGoogle(login, { claims }));
    expect(result.location).toBe("/dashboard");
    expect(await db.select().from(users)).toHaveLength(1);
  });

  it("never links an account by email", async () => {
    await finish(await start());
    const login = await start();
    const claims = { sub: "google-2" };
    const result = await finish(login, fakeGoogle(login, { claims }));
    expect(result.location).toBe("/login?error=email_in_use");
    expect(result.cookies).toEqual({ rc_oauth: "" });
    const rows = await db.select().from(users);
    expect(rows.map((row) => row.googleSub)).toEqual(["google-1"]);
  });

  it("accepts a state only once", async () => {
    const login = await start();
    expect((await finish(login)).location).toBe("/dashboard");
    const google = fakeGoogle(login);
    const replay = await finish(login, google);
    expect(replay.location).toBe("/login?error=expired");
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it("requires the browser and state that started the login", async () => {
    const [victim, attacker] = [await start(), await start()];
    const google = fakeGoogle(victim);
    const attempts = [
      await finish(victim, google, { code: "abc" }, ""),
      await finish(victim, google, { code: "abc" }, attacker.cookie),
      await finish(victim, google, { code: "abc" }, "rc_oauth=forged"),
      await finish(victim, google, { code: "abc", state: "x" }),
    ];
    for (const { location, cookies } of attempts) {
      expect(location).toBe("/login?error=expired");
      expect(cookies).toEqual({ rc_oauth: "" });
    }
    expect(google.fetch).not.toHaveBeenCalled();
  });

  it("rejects an attempt after ten minutes", async () => {
    const login = await start();
    await db
      .update(authAttempts)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(authAttempts.stateHash, await sha256(login.query.state ?? "")));
    expect((await finish(login)).location).toBe("/login?error=expired");
  });

  it("fails when the verifier does not match Google's challenge", async () => {
    const login = await start();
    const google = fakeGoogle(login, { challenge: await sha256("other") });
    expect((await finish(login, google)).location).toBe(
      "/login?error=google_failed",
    );
  });

  it.each<[string, FakeOptions]>([
    ["another nonce", { claims: { nonce: "x".repeat(43) } }],
    ["no nonce", { claims: { nonce: undefined } }],
    ["another issuer", { claims: { iss: "https://evil.example" } }],
    ["another audience", { claims: { aud: "other-client" } }],
    ["another requester", { claims: { azp: "other-client" } }],
    [
      "several audiences and no requester",
      { claims: { aud: [env.GOOGLE_CLIENT_ID, "other"], azp: undefined } },
    ],
    ["an expired token", { claims: { iat: 1, exp: 2 } }],
    ["an unverified email", { claims: { email_verified: false } }],
    ["another signing key", { signer: foreignKey }],
  ])("rejects an ID token with %s", async (_name, options) => {
    const login = await start();
    const result = await finish(login, fakeGoogle(login, options));
    expect(result.location).toBe("/login?error=google_failed");
    expect(result.cookies).toEqual({ rc_oauth: "" });
    expect(await db.select().from(users)).toEqual([]);
  });

  it("reports a cancelled consent and an unreachable Google", async () => {
    const denied = await start();
    const query = { error: "access_denied" };
    expect((await finish(denied, fakeGoogle(denied), query)).location).toBe(
      "/login?error=cancelled",
    );
    const offline: Google = {
      keys,
      fetch: () => Promise.reject(new Error("offline")),
    };
    expect((await finish(await start(), offline)).location).toBe(
      "/login?error=google_failed",
    );
  });
});

describe("pages", () => {
  beforeEach(() => {
    pageCookies.clear();
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, String(value));
  });
  const dashboard = () => DashboardPage({ searchParams: Promise.resolve({}) });
  const login = () => LoginPage({ searchParams: Promise.resolve({}) });

  it("sends anonymous and forged visitors from the dashboard to login", async () => {
    await expect(dashboard()).rejects.toThrow("redirect /login?resume");
    pageCookies.set("rc_access", "forged");
    await expect(dashboard()).rejects.toThrow("redirect /login?resume");
    await expect(login()).resolves.toBeTruthy();
  });

  it("shows the dashboard to a signed-in user, who skips login", async () => {
    const userId = "3f0c8a52-6d0e-4a57-9d3e-0b6c1f2a4e77";
    pageCookies.set("rc_access", await signAccessToken(env, userId));
    await expect(dashboard()).resolves.toBeTruthy();
    await expect(login()).rejects.toThrow("redirect /dashboard");
  });

  it("leads from the home page to login, or to the dashboard when signed in", async () => {
    const visitor = renderToStaticMarkup(await HomePage());
    expect(visitor).toContain('href="/login?resume"');
    expect(visitor).toContain('href="/dashboard"');
    pageCookies.set("rc_access", await signAccessToken(env, "3f0c8a52-6d0e-4a57-9d3e-0b6c1f2a4e77"));
    const member = renderToStaticMarkup(await HomePage());
    expect(member).toContain('href="/dashboard"');
    expect(member).not.toContain("/login");
  });
});
