import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { receiveIngestEvent } from "@/lib/ingest";

export function POST(request: Request): Promise<Response> {
  return respond(() =>
    receiveIngestEvent(request, { env: getEnv(), db: getDb() }),
  );
}
