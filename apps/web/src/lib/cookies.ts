import type { WebEnv } from "./env";

// Each path is as narrow as its readers allow. Setting and clearing share this
// table, because a browser deletes a cookie only when the path matches.
const PATHS = {
  rc_access: "/",
  rc_refresh: "/api/auth",
  rc_oauth: "/api/auth/google",
} as const;

export type CookieName = keyof typeof PATHS;
export const ACCESS_COOKIE = "rc_access";
export const REFRESH_COOKIE = "rc_refresh";
export const OAUTH_COOKIE = "rc_oauth";

type CookieEnv = Pick<WebEnv, "NODE_ENV">;

/** No Domain attribute, so the cookie stays on this exact host. */
export function setCookie(
  env: CookieEnv,
  name: CookieName,
  value: string,
  maxAgeSeconds: number,
): string {
  if (!/^[\w.-]*$/.test(value)) throw new Error("invalid cookie value");
  return [
    `${name}=${value}`,
    `Path=${PATHS[name]}`,
    `Max-Age=${maxAgeSeconds}`,
    "HttpOnly",
    "SameSite=Lax",
    // CLAUDE.md: local development runs on plain http://localhost.
    ...(env.NODE_ENV === "production" ? ["Secure"] : []),
  ].join("; ");
}

export function clearCookie(env: CookieEnv, name: CookieName): string {
  return setCookie(env, name, "", 0);
}

export function readCookie(request: Request, name: CookieName): string | null {
  for (const pair of (request.headers.get("cookie") ?? "").split(";")) {
    const separator = pair.indexOf("=");
    if (pair.slice(0, separator).trim() === name) {
      return pair.slice(separator + 1).trim() || null;
    }
  }
  return null;
}
