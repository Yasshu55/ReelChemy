import { importJWK, type JWTHeaderParameters, jwtVerify, SignJWT } from "jose";
import { z } from "zod";
import { ACCESS_COOKIE, readCookie } from "./cookies";
import { parsePrivateJwk, parsePublicJwks, type WebEnv } from "./env";
import { HttpError } from "./http";

export const ACCESS_TTL_SECONDS = 15 * 60;
const CLOCK_SKEW_SECONDS = 5;
const TOKEN_TYPE = "at+jwt";

export type AuthEnv = Pick<
  WebEnv,
  | "JWT_ISSUER"
  | "JWT_AUDIENCE"
  | "JWT_ACTIVE_KID"
  | "JWT_PRIVATE_KEY"
  | "JWT_PUBLIC_KEYS"
>;

const ClaimsSchema = z
  .object({ sub: z.uuid(), iat: z.int(), exp: z.int() })
  .refine(({ iat, exp }) => exp > iat && exp - iat <= ACCESS_TTL_SECONDS);

export async function signAccessToken(
  env: AuthEnv,
  userId: string,
): Promise<string> {
  const jwk = parsePrivateJwk(env.JWT_PRIVATE_KEY);
  if (!jwk) throw new Error("invalid signing key");
  const issuedAt = Math.floor(Date.now() / 1000);
  return new SignJWT()
    .setProtectedHeader({
      alg: "ES256",
      kid: env.JWT_ACTIVE_KID,
      typ: TOKEN_TYPE,
    })
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setSubject(userId)
    .setIssuedAt(issuedAt)
    .setExpirationTime(issuedAt + ACCESS_TTL_SECONDS)
    .sign(await importJWK(jwk, "ES256"));
}

/** Returns the user ID, or null for any token that is not valid right now. */
export async function verifyAccessToken(
  env: AuthEnv,
  token: string,
): Promise<string | null> {
  // Only configured keys count. Key URLs or keys inside the token are ignored.
  const resolveKey = (header: JWTHeaderParameters) => {
    const keys = parsePublicJwks(env.JWT_PUBLIC_KEYS)?.keys ?? [];
    const jwk = keys.find((key) => key.kid === header.kid);
    if (!jwk) throw new Error("unknown key");
    return importJWK(jwk, "ES256");
  };
  try {
    const { payload } = await jwtVerify(token, resolveKey, {
      algorithms: ["ES256"],
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
      typ: TOKEN_TYPE,
      requiredClaims: ["sub", "iat", "exp"],
      // Also rejects a token issued in the future.
      maxTokenAge: ACCESS_TTL_SECONDS,
      clockTolerance: CLOCK_SKEW_SECONDS,
    });
    return ClaimsSchema.safeParse(payload).data?.sub ?? null;
  } catch {
    return null;
  }
}

/**
 * Every project and upload route calls this, then also filters by the returned
 * ID in its SQL. A browser answers 401 by refreshing the session once.
 */
export async function requireAuth(
  request: Request,
  env: AuthEnv,
): Promise<{ userId: string }> {
  const token = readCookie(request, ACCESS_COOKIE);
  const userId = token && (await verifyAccessToken(env, token));
  if (!userId) throw new HttpError(401, "unauthenticated");
  return { userId };
}
