import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { writeStyleLater } from "@/lib/run-context";
import { receiveReferenceEvent } from "@/lib/user-styles";

export function POST(request: Request): Promise<Response> {
  return respond(() => receiveReferenceEvent(request, { env: getEnv(), db: getDb() }, writeStyleLater));
}
