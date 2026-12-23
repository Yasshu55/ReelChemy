import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { startGoogleLogin } from "@/lib/google";
import { respond } from "@/lib/http";

export function GET(request: Request): Promise<Response> {
  return respond(() =>
    startGoogleLogin(request, { env: getEnv(), db: getDb() }),
  );
}
