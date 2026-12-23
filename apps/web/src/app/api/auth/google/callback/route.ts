import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { finishGoogleLogin } from "@/lib/google";
import { respond } from "@/lib/http";

export function GET(request: Request): Promise<Response> {
  return respond(() =>
    finishGoogleLogin(request, { env: getEnv(), db: getDb() }),
  );
}
