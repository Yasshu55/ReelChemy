import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { receiveAssetEvent } from "@/lib/assets";

export function POST(request: Request): Promise<Response> {
  return respond(() =>
    receiveAssetEvent(request, { env: getEnv(), db: getDb() }),
  );
}
