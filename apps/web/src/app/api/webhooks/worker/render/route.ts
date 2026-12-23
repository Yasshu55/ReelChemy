import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { receiveRenderEvent } from "@/lib/render";

export function POST(request: Request): Promise<Response> {
  return respond(() =>
    receiveRenderEvent(request, { env: getEnv(), db: getDb() }),
  );
}
