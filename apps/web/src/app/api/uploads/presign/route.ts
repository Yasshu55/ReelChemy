import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { presignVideoUpload } from "@/lib/uploads";

export function POST(request: Request): Promise<Response> {
  return respond(() =>
    presignVideoUpload(request, { env: getEnv(), db: getDb() }),
  );
}
