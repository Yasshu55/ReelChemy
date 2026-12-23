import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { endSession } from "@/lib/refresh";

export function POST(request: Request): Promise<Response> {
  return respond(() => endSession(request, { env: getEnv(), db: getDb() }));
}
