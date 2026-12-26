import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { showUserStyles } from "@/lib/user-styles";

export async function GET(request: Request): Promise<Response> {
  return respond(() => showUserStyles(request, { env: getEnv(), db: getDb() }));
}
