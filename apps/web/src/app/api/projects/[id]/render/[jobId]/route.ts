import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";
import { showRender } from "@/lib/render";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; jobId: string }> },
): Promise<Response> {
  const { id, jobId } = await params;
  return respond(() =>
    showRender(request, id, jobId, { env: getEnv(), db: getDb() }),
  );
}
