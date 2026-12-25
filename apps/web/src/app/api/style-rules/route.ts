import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { showRules } from "@/lib/style-rules";

export async function GET(request: Request): Promise<Response> {
  return respond(() => showRules(request, { env: getEnv(), db: getDb() }));
}
