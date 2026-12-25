import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { receiveCutoutEvent } from "@/lib/cutouts";

export function POST(request: Request): Promise<Response> {
  return respond(() =>
    receiveCutoutEvent(request, { env: getEnv(), db: getDb() }),
  );
}
