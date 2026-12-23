import { getEnv, parsePublicJwks } from "@/lib/env";

// Read the keys on each request, never at build time.
export const dynamic = "force-dynamic";

/** Public keys only. Startup validation rejects a set that holds a private one. */
export function GET(): Response {
  return Response.json(parsePublicJwks(getEnv().JWT_PUBLIC_KEYS), {
    headers: { "cache-control": "public, max-age=300" },
  });
}
