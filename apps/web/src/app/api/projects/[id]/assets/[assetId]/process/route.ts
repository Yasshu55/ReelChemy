import { getDb } from "@/db/client";
import { processAsset } from "@/lib/assets";
import { getEnv } from "@/lib/env";
import { respond } from "@/lib/http";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string; assetId: string }> },
): Promise<Response> {
  const { id, assetId } = await params;
  return respond(() => processAsset(request, id, assetId, { env: getEnv(), db: getDb() }));
}
