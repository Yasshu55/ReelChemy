import { cookies } from "next/headers";
import { verifyAccessToken } from "./auth";
import { ACCESS_COOKIE } from "./cookies";
import { getEnv } from "./env";

/** For server-rendered pages. API routes use requireAuth instead. */
export async function getPageUserId(): Promise<string | null> {
  const token = (await cookies()).get(ACCESS_COOKIE)?.value;
  return token ? verifyAccessToken(getEnv(), token) : null;
}
