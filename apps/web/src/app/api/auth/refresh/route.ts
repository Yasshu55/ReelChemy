import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { refreshSession } from "@/lib/refresh";

export function POST(request: Request): Promise<Response> {
  return respond(() => refreshSession(request, { env: getEnv(), db: getDb() }));
}
