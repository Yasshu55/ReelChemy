import { parseEnv } from "node:util";
import { decodeJwt, importJWK, SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addMissing } from "../../../scripts/auth-keys.mjs";
import { GET as getJwks } from "../src/app/.well-known/jwks.json/route.ts";
import {
  requireAuth,
  signAccessToken,
  verifyAccessToken,
} from "../src/lib/auth.ts";
import { clearCookie, readCookie, setCookie } from "../src/lib/cookies.ts";
import { parsePrivateJwk, parsePublicJwks, type WebEnv } from "../src/lib/env.ts";
import { respond } from "../src/lib/http.ts";
import { requireOrigin } from "../src/lib/origin.ts";
import { fakeAuthSettings, fakeEnv } from "./fixtures.ts";

const env = fakeEnv();
const userId = "3f0c8a52-6d0e-4a57-9d3e-0b6c1f2a4e77";
const now = () => Math.floor(Date.now() / 1000);

/** Signs with the real key, so only the changed part can cause a rejection. */
async function forge(
  claims: Record<string, unknown> = {},
  header: Record<string, unknown> = {},
  signer: WebEnv = env,
) {
  const jwk = parsePrivateJwk(signer.JWT_PRIVATE_KEY);
  if (!jwk) throw new Error("no key");
  const payload = {
    iss: env.JWT_ISSUER,
    aud: env.JWT_AUDIENCE,
    sub: userId,
    iat: now(),
    exp: now() + 900,
    ...claims,
  };
  return new SignJWT(payload)
    .setProtectedHeader({
      alg: "ES256",
      kid: env.JWT_ACTIVE_KID,
      typ: "at+jwt",
      ...header,
    })
    .sign(await importJWK(jwk, "ES256"));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("access tokens", () => {
  it("identifies the user for fifteen minutes", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] });
    const token = await signAccessToken(env, userId);
    const { iat = 0, exp = 0 } = decodeJwt(token);
    expect(exp - iat).toBe(900);
    expect(await verifyAccessToken(env, token)).toBe(userId);
    vi.setSystemTime(Date.now() + 899_000);
    expect(await verifyAccessToken(env, token)).toBe(userId);
    vi.setSystemTime(Date.now() + 10_000);
    expect(await verifyAccessToken(env, token)).toBeNull();
  });

  it("accepts the control token used by the rejection cases", async () => {
    expect(await verifyAccessToken(env, await forge())).toBe(userId);
  });

  it.each<[string, Record<string, unknown>]>([
    ["no subject", { sub: undefined }],
    ["no issue time", { iat: undefined }],
    ["no expiry", { exp: undefined }],
    ["a subject that is not a UUID", { sub: "admin" }],
    ["another issuer", { iss: "https://evil.example" }],
    ["another audience", { aud: "other-app" }],
    ["a lifetime over fifteen minutes", { exp: now() + 3600 }],
    ["an issue time in the future", { iat: now() + 60, exp: now() + 120 }],
    ["an expiry in the past", { iat: now() - 600, exp: now() - 60 }],
  ])("rejects %s", async (_name, claims) => {
    expect(await verifyAccessToken(env, await forge(claims))).toBeNull();
  });

  it("rejects an unknown, missing or token-supplied key", async () => {
    const attacker = fakeEnv();
    const jwk = parsePublicJwks(attacker.JWT_PUBLIC_KEYS)?.keys[0];
    const cases = [
      await forge({}, { kid: "unknown" }),
      await forge({}, { kid: undefined }),
      await forge({}, {}, attacker),
      await forge({}, { kid: jwk?.kid, jwk }, attacker),
      await forge(
        {},
        { kid: jwk?.kid, jku: "https://evil.example/jwks.json" },
        attacker,
      ),
      await forge({}, { typ: "JWT" }),
    ];
    for (const token of cases) {
      expect(await verifyAccessToken(env, token)).toBeNull();
    }
  });

  it("rejects every algorithm except ES256", async () => {
    const encode = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString("base64url");
    const claims = decodeJwt(await forge());
    const header = { kid: env.JWT_ACTIVE_KID, typ: "at+jwt" };
    const unsigned = `${encode({ ...header, alg: "none" })}.${encode(claims)}.`;
    const symmetric = await new SignJWT(claims)
      .setProtectedHeader({ ...header, alg: "HS256" })
      .sign(new TextEncoder().encode(env.JWT_PUBLIC_KEYS));
    for (const token of [unsigned, symmetric, "", "a.b.c"]) {
      expect(await verifyAccessToken(env, token)).toBeNull();
    }
  });

  it("keeps old tokens valid while keys rotate", async () => {
    const next = fakeAuthSettings();
    const keysOf = (text: string) => parsePublicJwks(text)?.keys ?? [];
    const both = JSON.stringify({
      keys: [...keysOf(env.JWT_PUBLIC_KEYS), ...keysOf(next.JWT_PUBLIC_KEYS)],
    });
    const oldToken = await signAccessToken(env, userId);
    const published = { ...env, JWT_PUBLIC_KEYS: both };
    const switched = fakeEnv({ ...next, JWT_PUBLIC_KEYS: both });
    const retired = fakeEnv(next);

    const settings = { JWT_AUDIENCE: env.JWT_AUDIENCE };
    const newToken = await signAccessToken({ ...switched, ...settings }, userId);
    // Instances still on the first deployment already accept the new key.
    expect(await verifyAccessToken(published, newToken)).toBe(userId);
    expect(await verifyAccessToken(switched, oldToken)).toBe(userId);
    expect(await verifyAccessToken(retired, oldToken)).toBeNull();
    expect(await verifyAccessToken(retired, newToken)).toBe(userId);
  });
});

describe("requireAuth", () => {
  const request = (cookie?: string) =>
    new Request("http://localhost:3000/api/projects", {
      ...(cookie ? { headers: { cookie } } : {}),
    });

  it("reads only the access cookie", async () => {
    const token = await signAccessToken(env, userId);
    const cookie = `a=b; rc_access=${token}`;
    expect(await requireAuth(request(cookie), env)).toEqual({ userId });
    for (const bad of [undefined, `x_rc_access=${token}`, "rc_access="]) {
      const response = await respond(async () =>
        Response.json(await requireAuth(request(bad), env)),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });
});

describe("cookies", () => {
  const attributes = (cookie: string) => cookie.split("; ").slice(1).sort();

  it("is host-only, HttpOnly and Lax, and Secure only in production", () => {
    const base = ["HttpOnly", "Max-Age=60", "SameSite=Lax"];
    const production = { NODE_ENV: "production" } as const;
    const development = { NODE_ENV: "development" } as const;
    expect(attributes(setCookie(development, "rc_access", "v", 60))).toEqual(
      [...base, "Path=/"].sort(),
    );
    expect(attributes(setCookie(production, "rc_access", "v", 60))).toEqual(
      [...base, "Path=/", "Secure"].sort(),
    );
    expect(attributes(setCookie(production, "rc_refresh", "v", 60))).toEqual(
      [...base, "Path=/api/auth", "Secure"].sort(),
    );
  });

  it("clears with the attributes it was set with", () => {
    for (const name of ["rc_access", "rc_refresh"] as const) {
      const set = attributes(setCookie(env, name, "v", 60));
      const cleared = clearCookie(env, name);
      expect(cleared.startsWith(`${name}=; `)).toBe(true);
      expect(attributes(cleared)).toEqual(
        set.map((part) => (part.startsWith("Max-Age") ? "Max-Age=0" : part)),
      );
    }
  });

  it("refuses a value that could add attributes", () => {
    expect(() => setCookie(env, "rc_access", "v; Domain=x", 60)).toThrow();
    const request = new Request("http://localhost:3000", {
      headers: { cookie: "rc_refresh=abc" },
    });
    expect(readCookie(request, "rc_refresh")).toBe("abc");
    expect(readCookie(request, "rc_access")).toBeNull();
  });
});

describe("origin", () => {
  it.each([
    [undefined, 403],
    ["null", 403],
    ["https://evil.example", 403],
    ["http://localhost:3001", 403],
    ["https://localhost:3000", 403],
    ["http://localhost:3000.evil.example", 403],
    ["http://localhost:3000", 200],
  ])("answers Origin %s with %i", async (origin, status) => {
    const request = new Request("http://localhost:3000/api/auth/logout", {
      method: "POST",
      ...(origin ? { headers: { origin } } : {}),
    });
    const response = await respond(async () => {
      requireOrigin(request, env);
      return new Response();
    });
    expect(response.status).toBe(status);
  });
});

describe("published keys", () => {
  it("serves the public keys and never the private one", async () => {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, String(value));
    const response = getJwks();
    const text = await response.text();
    const secret = parsePrivateJwk(env.JWT_PRIVATE_KEY)?.d ?? "";
    expect(secret).toHaveLength(43);
    expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toEqual(JSON.parse(env.JWT_PUBLIC_KEYS));
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
  });
});

describe("key script", () => {
  it("adds only missing settings, once", () => {
    const { text, added } = addMissing(
      "APP_ORIGIN=http://localhost:3000\nJWT_ISSUER=\nR2_BUCKET=keep\n",
    );
    expect(added).toHaveLength(9);
    const settings = parseEnv(text);
    expect(settings.R2_BUCKET).toBe("keep");
    expect(text.match(/^JWT_ISSUER=/gm)).toHaveLength(1);
    expect(settings.AUTH_COOKIE_SECRET).toHaveLength(43);
    expect(fakeEnv(settings as Record<string, string>).JWT_ACTIVE_KID).toBe(
      settings.JWT_ACTIVE_KID,
    );
    expect(addMissing(text)).toEqual({ text, added: [] });
  });

  it("refuses to mix a new key with part of an old one", () => {
    expect(() => addMissing("JWT_ACTIVE_KID=old\n")).toThrow("JWT_ACTIVE_KID");
  });
});
