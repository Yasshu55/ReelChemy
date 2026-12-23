import { getDb } from "@/db/client";
import { moveHistory } from "@/lib/edits";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  return respond(() =>
    moveHistory(request, id, "redo", { env: getEnv(), db: getDb() }),
  );
}
