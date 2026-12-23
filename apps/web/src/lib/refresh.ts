import { sql } from "drizzle-orm";
import { base64url } from "jose";
import { z } from "zod";
import type { Db } from "../db/client";
import { refreshTokens } from "../db/schema";
import { ACCESS_TTL_SECONDS, signAccessToken } from "./auth";
import {
  ACCESS_COOKIE,
  clearCookie,
  readCookie,
  REFRESH_COOKIE,
  setCookie,
} from "./cookies";
import type { WebEnv } from "./env";
import { requireOrigin } from "./origin";
import { clientIp, takeToken } from "./rate-limit";

/** Fixed for the whole family. Rotation never extends it. */
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60;

export interface AuthContext {
  env: WebEnv;
  db: Db;
}

/** 32 random bytes, safe in a cookie or URL. */
export function randomToken(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return base64url.encode(new Uint8Array(digest));
}

async function sessionCookies(
  env: WebEnv,
  userId: string,
  refreshToken: string,
  expiresIn: number,
): Promise<string[]> {
  return [
    setCookie(
      env,
      ACCESS_COOKIE,
      await signAccessToken(env, userId),
      ACCESS_TTL_SECONDS,
    ),
    setCookie(env, REFRESH_COOKIE, refreshToken, expiresIn),
  ];
}

/** Starts a new token family after a login. Returns the cookies to set. */
export async function createSession(
  { env, db }: AuthContext,
  userId: string,
): Promise<string[]> {
  const token = randomToken();
  await db.insert(refreshTokens).values({
    userId,
    familyId: crypto.randomUUID(),
    tokenHash: await sha256(token),
    expiresAt: new Date(Date.now() + SESSION_TTL_SECONDS * 1000),
  });
  return sessionCookies(env, userId, token, SESSION_TTL_SECONDS);
}

function reply(status: number, cookies: string[]): Response {
  const headers = new Headers({ "cache-control": "no-store" });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return status === 204
    ? new Response(null, { status, headers })
    : Response.json({ error: "session_ended" }, { status, headers });
}

const clearSession = (env: WebEnv) => [
  clearCookie(env, ACCESS_COOKIE),
  clearCookie(env, REFRESH_COOKIE),
];

const RotationSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("rotated"),
    user_id: z.uuid(),
    expires_in: z.int().nonnegative(),
  }),
  z.object({ outcome: z.enum(["unknown", "expired", "revoked", "replayed"]) }),
]);

export async function refreshSession(
  request: Request,
  { env, db }: AuthContext,
): Promise<Response> {
  requireOrigin(request, env);
  const token = readCookie(request, REFRESH_COOKIE);
  if (!token) return reply(401, clearSession(env));

  // Generous, because an office can share one address.
  await takeToken(db, `refresh:${clientIp(request)}`, 300);
  const successor = randomToken();
  const { rows } = await db.execute(
    sql`select * from rotate_refresh_token(${await sha256(token)}, ${await sha256(successor)})`,
  );
  const rotation = RotationSchema.parse(rows[0]);
  if (rotation.outcome !== "rotated") return reply(401, clearSession(env));
  return reply(
    204,
    await sessionCookies(env, rotation.user_id, successor, rotation.expires_in),
  );
}

/** An access token already issued stays valid until it expires. */
export async function endSession(
  request: Request,
  { env, db }: AuthContext,
): Promise<Response> {
  requireOrigin(request, env);
  const token = readCookie(request, REFRESH_COOKIE);
  if (token) {
    await db.execute(sql`select revoke_refresh_family(${await sha256(token)})`);
  }
  return reply(204, clearSession(env));
}
