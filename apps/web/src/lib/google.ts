import { and, eq, gt, lt, sql } from "drizzle-orm";
import {
  base64url,
  createRemoteJWKSet,
  EncryptJWT,
  jwtDecrypt,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";
import { z } from "zod";
import { authAttempts, users } from "../db/schema";
import { clearCookie, OAUTH_COOKIE, readCookie, setCookie } from "./cookies";
import type { WebEnv } from "./env";
import { HttpError } from "./http";
import { clientIp, takeToken } from "./rate-limit";
import {
  type AuthContext,
  createSession,
  randomToken,
  sha256,
} from "./refresh";

const AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ATTEMPT_TTL_SECONDS = 10 * 60;
const GOOGLE_TIMEOUT_MS = 10_000;

/** Codes the login page knows how to explain. */
export type LoginError =
  | "cancelled"
  | "email_in_use"
  | "expired"
  | "google_failed"
  | "rate_limited";

export interface Google {
  fetch: typeof fetch;
  keys: JWTVerifyGetKey;
}

export const google: Google = {
  fetch: (input, init) => fetch(input, init),
  // Caches only Google's public keys between requests.
  keys: createRemoteJWKSet(new URL(KEYS_URL)),
};

const AttemptSchema = z.object({
  state: z.string().length(43),
  nonce: z.string().length(43),
  verifier: z.string().length(43),
});
type Attempt = z.infer<typeof AttemptSchema>;

const redirectUri = (env: WebEnv) =>
  `${env.APP_ORIGIN}/api/auth/google/callback`;
const cookieKey = (env: WebEnv) => base64url.decode(env.AUTH_COOKIE_SECRET);

function redirect(location: string | URL, cookies: string[]): Response {
  const headers = new Headers({
    location: String(location),
    "cache-control": "no-store",
    // The callback address holds a code. Do not pass it on.
    "referrer-policy": "no-referrer",
  });
  for (const cookie of cookies) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function loginFailed(env: WebEnv, error: LoginError): Response {
  return redirect(`${env.APP_ORIGIN}/login?error=${error}`, [
    clearCookie(env, OAUTH_COOKIE),
  ]);
}

export async function startGoogleLogin(
  request: Request,
  { env, db }: AuthContext,
): Promise<Response> {
  try {
    await takeToken(db, `login:${clientIp(request)}`, 30);
  } catch (error) {
    if (error instanceof HttpError) return loginFailed(env, "rate_limited");
    throw error;
  }

  const attempt: Attempt = {
    state: randomToken(),
    nonce: randomToken(),
    verifier: randomToken(),
  };
  const expiresAt = new Date(Date.now() + ATTEMPT_TTL_SECONDS * 1000);
  await db.delete(authAttempts).where(lt(authAttempts.expiresAt, sql`now()`));
  await db
    .insert(authAttempts)
    .values({ stateHash: await sha256(attempt.state), expiresAt });
  const cookie = await new EncryptJWT(attempt)
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .setExpirationTime(expiresAt)
    .encrypt(cookieKey(env));

  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri(env),
    response_type: "code",
    scope: "openid email profile",
    state: attempt.state,
    nonce: attempt.nonce,
    code_challenge: await sha256(attempt.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return redirect(url, [
    setCookie(env, OAUTH_COOKIE, cookie, ATTEMPT_TTL_SECONDS),
  ]);
}

/** Returns this browser's own attempt if the state matches it. */
async function readAttempt(
  request: Request,
  env: WebEnv,
): Promise<Attempt | null> {
  const cookie = readCookie(request, OAUTH_COOKIE);
  if (!cookie) return null;
  try {
    const { payload } = await jwtDecrypt(cookie, cookieKey(env), {
      keyManagementAlgorithms: ["dir"],
      contentEncryptionAlgorithms: ["A256GCM"],
    });
    const attempt = AttemptSchema.parse(payload);
    const state = new URL(request.url).searchParams.get("state");
    return state === attempt.state ? attempt : null;
  } catch {
    return null;
  }
}

const IdentitySchema = z.object({
  sub: z.string().min(1).max(255),
  email: z.email().toLowerCase(),
  email_verified: z.literal(true),
  name: z.string().optional(),
  nonce: z.string(),
  azp: z.string().optional(),
  aud: z.union([z.string(), z.array(z.string())]),
});
type Identity = z.infer<typeof IdentitySchema>;

/** Null means Google refused the code or its answer failed a check. */
async function fetchIdentity(
  env: WebEnv,
  code: string,
  attempt: Attempt,
  { fetch, keys }: Google,
): Promise<Identity | null> {
  try {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri(env),
        code_verifier: attempt.verifier,
      }),
      // Workers do not support "error". A redirect is not ok, so it fails below.
      redirect: "manual",
      signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const { id_token } = z
      .object({ id_token: z.string() })
      .parse(await response.json());
    const { payload } = await jwtVerify(id_token, keys, {
      algorithms: ["RS256"],
      issuer: ["https://accounts.google.com", "accounts.google.com"],
      audience: env.GOOGLE_CLIENT_ID,
      requiredClaims: ["sub", "iat", "exp", "nonce"],
      clockTolerance: 5,
    });
    const identity = IdentitySchema.parse(payload);
    // A token for several audiences must name this app as its requester.
    const needsAzp = Array.isArray(identity.aud) && identity.aud.length > 1;
    const azpOk =
      identity.azp === undefined
        ? !needsAzp
        : identity.azp === env.GOOGLE_CLIENT_ID;
    return azpOk && identity.nonce === attempt.nonce ? identity : null;
  } catch {
    return null;
  }
}

/** Null means the email belongs to another account. Never link by email. */
async function findOrCreateUser(
  { db }: AuthContext,
  identity: Identity,
): Promise<string | null> {
  const [created] = await db
    .insert(users)
    .values({
      email: identity.email,
      name: identity.name ?? null,
      googleSub: identity.sub,
    })
    .onConflictDoNothing()
    .returning({ id: users.id });
  if (created) return created.id;
  const [existing] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.googleSub, identity.sub));
  return existing?.id ?? null;
}

export async function finishGoogleLogin(
  request: Request,
  context: AuthContext,
  provider: Google = google,
): Promise<Response> {
  const { env, db } = context;
  const attempt = await readAttempt(request, env);
  if (!attempt) return loginFailed(env, "expired");
  // Deleting the row is what makes the state single-use.
  const consumed = await db
    .delete(authAttempts)
    .where(
      and(
        eq(authAttempts.stateHash, await sha256(attempt.state)),
        gt(authAttempts.expiresAt, sql`now()`),
      ),
    )
    .returning({ stateHash: authAttempts.stateHash });
  if (consumed.length === 0) return loginFailed(env, "expired");

  const params = new URL(request.url).searchParams;
  if (params.get("error") === "access_denied") {
    return loginFailed(env, "cancelled");
  }
  const code = params.get("code");
  const identity =
    code && (await fetchIdentity(env, code, attempt, provider));
  if (!identity) return loginFailed(env, "google_failed");

  const userId = await findOrCreateUser(context, identity);
  if (!userId) return loginFailed(env, "email_in_use");
  return redirect(`${env.APP_ORIGIN}/dashboard`, [
    ...(await createSession(context, userId)),
    clearCookie(env, OAUTH_COOKIE),
  ]);
}
